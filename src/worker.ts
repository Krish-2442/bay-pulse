// Must stay the first import so BigInt serialization exists before any other module runs.
import './shared/bigint-json.js';

import { env } from './config/env.js';
import { closeDatabase } from './infra/db/prisma-client.js';
import { closeMailer } from './infra/mail/mailer.js';
import { closeQueues } from './infra/queue/queues.js';
import { closeRedis, redis } from './infra/redis/redis-client.js';
import { createLogger } from './shared/logger.js';
import { startWorkers } from './worker-runtime.js';

const WORKER_DRAIN_MS = 25_000;
const FORCED_EXIT_MS = 30_000;

const logger = createLogger('worker');
let stopping = false;

// Jobs that change appointments clear the availability and balance caches and PUBLISH live
// events through this client; the worker never subscribes, so it needs no subscriber connection.
redis.on('error', (error) => logger.warn({ err: error }, 'Redis connection error'));
redis.connect().catch(() => undefined);

const runtime = startWorkers();

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) {
        return;
    }

    stopping = true;
    logger.info({ signal }, 'Worker shutting down: finishing active jobs');

    // Last resort if a job or dependency hangs; a killed job is picked up again as stalled.
    const forcedExit = setTimeout(() => {
        logger.fatal('Shutdown exceeded 30 s, forcing exit');
        process.exit(1);
    }, FORCED_EXIT_MS);
    forcedExit.unref();

    await runtime.stop(WORKER_DRAIN_MS);
    await closeQueues();
    // No job is running any more, so no send can be cut off mid-message.
    closeMailer();
    await Promise.allSettled([closeDatabase(), closeRedis()]);

    logger.info('Worker stopped');
    process.exit(0);
};

process.on('SIGTERM', (signal) => void shutdown(signal));
process.on('SIGINT', (signal) => void shutdown(signal));

logger.info({ nodeEnv: env.NODE_ENV }, 'Worker process ready');
