// Must stay the first import so BigInt serialization exists before any other module runs.
import './shared/bigint-json.js';

import type { Worker } from 'bullmq';

import { env } from './config/env.js';
import { closeDatabase } from './infra/db/prisma-client.js';
import { createEmailWorker } from './infra/mail/email.worker.js';
import { closeMailer } from './infra/mail/mailer.js';
import { attachDeadLetter } from './infra/queue/dead-letter.js';
import { closeConnection, closeQueues, createWorkerConnection } from './infra/queue/queues.js';
import { closeRedis, redis } from './infra/redis/redis-client.js';
import { ensureBucket } from './infra/storage/s3-client.js';
import {
    createAppointmentTimersWorker,
    createMaintenanceWorker,
    scheduleNoShowSweeper,
    SWEEP_INTERVAL_MS,
} from './modules/appointments/appointments.worker.js';
import { createBillingTimersWorker } from './modules/billing/billing.worker.js';
import { createWebhooksWorker } from './modules/billing/webhooks.worker.js';
import { scheduleMonthlyStatements } from './modules/documents/documents.service.js';
import { createDocumentsWorker } from './modules/documents/documents.worker.js';
import { createLogger } from './shared/logger.js';

const FORCED_EXIT_MS = 30_000;

const logger = createLogger('worker');
let stopping = false;

// Jobs that change appointments clear the availability and balance caches and PUBLISH live
// events through this client; the worker never subscribes, so it needs no subscriber connection.
redis.on('error', (error) => logger.warn({ err: error }, 'Redis connection error'));
redis.connect().catch(() => undefined);

// One connection shared by every worker; each worker duplicates it for its blocking reads.
const connection = createWorkerConnection();

const workers: Worker[] = [
    createEmailWorker(connection),
    createAppointmentTimersWorker(connection),
    createBillingTimersWorker(connection),
    createDocumentsWorker(connection),
    createMaintenanceWorker(connection),
    createWebhooksWorker(connection),
];

for (const worker of workers) {
    attachDeadLetter(worker);

    worker.on('error', (error) => logger.warn({ err: error, queue: worker.name }, 'Worker error'));
    worker.on('failed', (job, error) => {
        const attempt = { queue: worker.name, jobId: job?.id, attemptsMade: job?.attemptsMade };
        logger.warn({ ...attempt, err: error }, 'Job attempt failed');
    });
    worker.on('completed', (job, result) => {
        logger.info({ queue: worker.name, jobId: job.id, result }, 'Job completed');
    });
}

// Not awaited before processing starts: with Redis down it simply waits for the connection.
scheduleNoShowSweeper()
    .then(() => logger.info({ everyMs: SWEEP_INTERVAL_MS }, 'No-show sweeper scheduled'))
    .catch((error: unknown) => logger.error({ err: error }, 'No-show sweeper not scheduled'));

scheduleMonthlyStatements()
    .then(() => logger.info('Monthly statements scheduled for 02:00 IST on the 1st'))
    .catch((error: unknown) => logger.error({ err: error }, 'Monthly statements not scheduled'));

// Floci keeps no volume, so its bucket vanishes with the container; real AWS buckets are
// provisioned by hand and the worker's credentials need no CreateBucket permission there.
if (env.AWS_ENDPOINT_URL !== undefined) {
    ensureBucket()
        .then((result) => logger.info({ bucket: env.S3_BUCKET, result }, 'Document bucket ready'))
        .catch((error: unknown) => logger.error({ err: error }, 'Document bucket not ready'));
}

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

    // close() stops fetching new jobs and waits for the running ones to finish.
    await Promise.allSettled(workers.map((worker) => worker.close()));
    await closeQueues();
    // No job is running any more, so no send can be cut off mid-message.
    closeMailer();
    await Promise.allSettled([closeDatabase(), closeConnection(connection), closeRedis()]);

    logger.info('Worker stopped');
    process.exit(0);
};

process.on('SIGTERM', (signal) => void shutdown(signal));
process.on('SIGINT', (signal) => void shutdown(signal));

logger.info({ nodeEnv: env.NODE_ENV, queues: workers.map((w) => w.name) }, 'Worker started');
