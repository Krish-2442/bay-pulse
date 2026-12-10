// Must stay the first import so BigInt serialization exists before any other module runs.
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

// A failed first attempt is already logged by the error listener and retried by ioredis.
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

    // Last resort if a dependency hangs on close; unref so the timer never holds the process open.
    const forcedExit = setTimeout(() => {
        logger.fatal('Shutdown exceeded 30 s, forcing exit');
        process.exit(1);
    }, FORCED_EXIT_MS);
    forcedExit.unref();

    // close() refuses new connections at once, but resolves only when every connection has ended.
    const drained = closeServer(server, DRAIN_TIMEOUT_MS);

    // An event stream never ends on its own: each one gets `retry: 3000` and is closed now, so the
    // browser reconnects to a healthy instance instead of holding the drain for 25 s.
    const endedStreams = stopAcceptingStreams();
    logger.info({ endedStreams }, 'Live streams told to reconnect');

    await drained;
    // In-flight requests have drained, so no send is still using a pooled SMTP connection.
    closeMailer();
    // After the drain, so no request is still adding a job on the shared producer connection.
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
    // Never fatal: a mail outage must not stop bookings; it only makes email-sending routes 503.
    void verifyMailer();
});

// npm and tsx relay Ctrl+C, so a second signal can arrive mid-drain; the draining guard ignores it.
process.on('SIGTERM', (signal) => void shutdown(signal));
process.on('SIGINT', (signal) => void shutdown(signal));
