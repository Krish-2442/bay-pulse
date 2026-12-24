import type { Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import { env } from './config/env.js';
import { createEmailWorker } from './infra/mail/email.worker.js';
import { attachDeadLetter } from './infra/queue/dead-letter.js';
import { closeConnection, createWorkerConnection } from './infra/queue/queues.js';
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
import { withTimeout } from './shared/timeout.js';

export interface WorkerRuntime {
    /** Takes no new jobs and waits for the active ones, but never longer than the timeout. */
    stop: (timeoutMs: number) => Promise<void>;
}

const logger = createLogger('worker');

const createWorkers = (connection: Redis): Worker[] => {
    return [
        createEmailWorker(connection),
        createAppointmentTimersWorker(connection),
        createBillingTimersWorker(connection),
        createDocumentsWorker(connection),
        createMaintenanceWorker(connection),
        createWebhooksWorker(connection),
    ];
};

const watchWorker = (worker: Worker): void => {
    attachDeadLetter(worker);

    worker.on('error', (error) => logger.warn({ err: error, queue: worker.name }, 'Worker error'));
    worker.on('failed', (job, error) => {
        const attempt = { queue: worker.name, jobId: job?.id, attemptsMade: job?.attemptsMade };
        logger.warn({ ...attempt, err: error }, 'Job attempt failed');
    });
    worker.on('completed', (job, result) => {
        logger.info({ queue: worker.name, jobId: job.id, result }, 'Job completed');
    });
};

// Not awaited before processing starts: with Redis down it simply waits for the connection.
const scheduleRecurringJobs = (): void => {
    scheduleNoShowSweeper()
        .then(() => logger.info({ everyMs: SWEEP_INTERVAL_MS }, 'No-show sweeper scheduled'))
        .catch((error: unknown) => logger.error({ err: error }, 'No-show sweeper not scheduled'));

    scheduleMonthlyStatements()
        .then(() => logger.info('Monthly statements scheduled for 02:00 IST on the 1st'))
        .catch((error: unknown) => {
            logger.error({ err: error }, 'Monthly statements not scheduled');
        });
};

// Floci keeps no volume, so its bucket vanishes with the container. Hosted buckets already
// exist, and there this is only an existence check.
const prepareBucket = (): void => {
    if (env.AWS_ENDPOINT_URL === undefined) {
        return;
    }

    ensureBucket()
        .then((result) => logger.info({ bucket: env.S3_BUCKET, result }, 'Document bucket ready'))
        .catch((error: unknown) => logger.error({ err: error }, 'Document bucket not ready'));
};

/** Starts every queue worker; used by the worker process and by an API with embedded workers. */
export const startWorkers = (): WorkerRuntime => {
    // One connection shared by every worker; each worker duplicates it for its blocking reads.
    const connection = createWorkerConnection();
    const workers = createWorkers(connection);

    for (const worker of workers) {
        watchWorker(worker);
    }

    scheduleRecurringJobs();
    prepareBucket();
    logger.info({ queues: workers.map((worker) => worker.name) }, 'Workers started');

    const stop = async (timeoutMs: number): Promise<void> => {
        const closed = Promise.allSettled(workers.map((worker) => worker.close()));

        try {
            await withTimeout(closed, timeoutMs, 'Worker shutdown');
        } catch (error) {
            // BullMQ sees the lost lock and runs the job again on the next start.
            logger.warn({ err: error }, 'Active jobs cut off; they will be retried');
        }

        await closeConnection(connection);
    };

    return { stop };
};
