// Keep first: BigInt JSON support must exist before any other module loads
import './shared/bigint-json.js';

import { createServer, type Server } from 'node:http';

import { createApp } from './app.js';
import { env } from './config/env.js';
import { pgPool, pingDatabase } from './infra/db/pg-pool.js';
import { closeDatabase } from './infra/db/prisma-client.js';
import { closeMailer, verifyMailer } from './infra/mail/mailer.js';
import { closeQueues } from './infra/queue/queues.js';
import { closeSubscriber, subscriber } from './infra/redis/pubsub.js';
import { closeRedis, pingRedis, redis } from './infra/redis/redis-client.js';
import { stopAcceptingStreams } from './modules/stream/stream.service.js';
import { createLogger } from './shared/logger.js';

const DRAIN_TIMEOUT_MS = 25_000;
const FORCED_EXIT_MS = 30_000;

const logger = createLogger('api');
let draining = false;

pgPool.on('error', (error) => logger.warn({ err: error }, 'Idle PostgreSQL client error'));
redis.on('error', (error) => logger.warn({ err: error }, 'Redis connection error'));
redis.on('ready', () => logger.info('Redis connection ready'));
subscriber.on('error', (error) => logger.warn({ err: error }, 'Redis subscriber connection error'));

// Errors are logged by the listeners above and ioredis keeps retrying
redis.connect().catch(() => undefined);
subscriber.connect().catch(() => undefined);

const app = createApp({
    logger,
    readiness: {
        isDraining: () => draining,
        checks: { postgres: pingDatabase, redis: pingRedis },
    },
});

const server = createServer(app);

const closeServer = (httpServer: Server, timeoutMs: number): Promise<void> =>
    new Promise((resolve) => {
        const forceClose = setTimeout(() => httpServer.closeAllConnections(), timeoutMs);

        httpServer.close(() => {
            clearTimeout(forceClose);
            resolve();
        });
    });

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (draining) {
        return;
    }

    draining = true;
    logger.info({ signal }, 'Shutdown started: readiness failing, draining in-flight requests');

    // Backstop if a close hangs; unref so the timer alone can't keep the process alive
    const forcedExit = setTimeout(() => {
        logger.fatal('Shutdown exceeded 30 s, forcing exit');
        process.exit(1);
    }, FORCED_EXIT_MS);
    forcedExit.unref();

    const drained = closeServer(server, DRAIN_TIMEOUT_MS);

    // SSE streams never end on their own, so close them now and let browsers reconnect elsewhere
    const endedStreams = stopAcceptingStreams();
    logger.info({ endedStreams }, 'Live streams told to reconnect');

    await drained;
    // Only after the drain, so no request is still sending mail or adding jobs
    closeMailer();
    await closeQueues();
    await Promise.allSettled([closeDatabase(), closeRedis(), closeSubscriber()]);

    logger.info('Shutdown complete');
    process.exit(0);
};

server.on('error', (error) => {
    logger.fatal({ err: error }, 'HTTP server failed');
    process.exit(1);
});

server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, nodeEnv: env.NODE_ENV }, 'API listening');
    // Not fatal: a mail outage only makes email routes 503
    void verifyMailer();
});

// npm/tsx can relay a second Ctrl+C mid-drain; the draining flag ignores it
process.on('SIGTERM', (signal) => void shutdown(signal));
process.on('SIGINT', (signal) => void shutdown(signal));
