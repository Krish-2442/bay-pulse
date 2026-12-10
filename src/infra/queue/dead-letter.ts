import type { Job, Worker } from 'bullmq';

import { createLogger } from '../../shared/logger.js';
import { deadLetterJobId } from './job-ids.js';
import { enqueue } from './queues.js';

/** What an operator needs to understand and replay a job that failed for good. */
export interface DeadLetterRecord {
    queue: string;
    jobId: string;
    jobName: string;
    data: unknown;
    failedReason: string;
    attemptsMade: number;
    failedAt: string;
}

/** The two fields of a BullMQ job that decide whether another attempt will follow. */
export interface AttemptInfo {
    attemptsMade: number;
    opts: { attempts?: number };
}

export const DEAD_LETTER_JOB_NAME = 'failed-job';

const logger = createLogger('dead-letter');

/**
 * BullMQ emits 'failed' after every attempt, retried or not. A failure is final once the attempts
 * are used up (attemptsMade is already incremented here) or the job threw UnrecoverableError.
 */
export const isFinalFailure = (job: AttemptInfo, error: Error): boolean => {
    if (error.name === 'UnrecoverableError') {
        return true;
    }

    const attempts = job.opts.attempts ?? 1;
    return job.attemptsMade >= attempts;
};

const copyToDeadLetter = async (queueName: string, job: Job, error: Error): Promise<void> => {
    const jobId = job.id ?? 'unknown';
    const record: DeadLetterRecord = {
        queue: queueName,
        jobId,
        jobName: job.name,
        data: job.data,
        failedReason: error.message,
        attemptsMade: job.attemptsMade,
        failedAt: new Date().toISOString(),
    };
    const context = { queue: queueName, jobId, jobName: job.name, attemptsMade: job.attemptsMade };

    try {
        await enqueue('dead-letter', DEAD_LETTER_JOB_NAME, record, {
            jobId: deadLetterJobId(queueName, jobId),
        });
        logger.error({ ...context, err: error }, 'Job failed for good; copied to dead-letter');
    } catch (copyError) {
        // The original stays in the failed set either way, so nothing is lost, only less visible.
        logger.error({ ...context, err: copyError }, 'Job failed for good; copy failed');
    }
};

export const attachDeadLetter = (worker: Worker): void => {
    worker.on('failed', (job, error) => {
        if (job === undefined || !isFinalFailure(job, error)) {
            return;
        }

        void copyToDeadLetter(worker.name, job, error);
    });
};
