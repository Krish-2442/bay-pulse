import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';

import { env } from '../../config/env.js';
import { createLogger } from '../../shared/logger.js';
import { withTimeout } from '../../shared/timeout.js';

export const QUEUE_NAMES = [
    'appointment-timers',
    'billing-timers',
    'emails',
    'documents',
    'maintenance',
    'webhooks-out',
    'dead-letter',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

export const ENQUEUE_TIMEOUT_MS = 1_000;

const DAY_SECONDS = 24 * 60 * 60;

const logger = createLogger('queue');

let producerConnection: Redis | null = null;
const queues = new Map<QueueName, Queue>();

const defaultJobOptionsFor = (name: QueueName): JobsOptions => {
    switch (name) {
        case 'appointment-timers':
        case 'billing-timers':
        case 'emails':
            return {
                attempts: 5,
                backoff: { type: 'exponential', delay: 2_000 },
                // Finished jobs stay visible in Bull Board for a day; failures for a week.
                removeOnComplete: { age: DAY_SECONDS, count: 1_000 },
                removeOnFail: { age: 7 * DAY_SECONDS },
            };
        case 'documents':
            return {
                attempts: 3,
                backoff: { type: 'exponential', delay: 2_000 },
                // A finished id must not linger: if the PDF later goes missing, the download
                // route re-adds the same id, and BullMQ ignores add() for an id it still holds.
                removeOnComplete: true,
                removeOnFail: { age: 7 * DAY_SECONDS },
            };
        case 'maintenance':
            return {
                attempts: 3,
                backoff: { type: 'exponential', delay: 2_000 },
                removeOnComplete: { count: 100 },
                removeOnFail: { age: 7 * DAY_SECONDS },
            };
        case 'webhooks-out':
            return {
                // 8 attempts from 1 s doubling: about two minutes before the copy goes to the DLQ.
                attempts: 8,
                backoff: { type: 'exponential', delay: 1_000 },
                removeOnComplete: { age: DAY_SECONDS, count: 1_000 },
                removeOnFail: { age: 7 * DAY_SECONDS },
            };
        case 'dead-letter':
            // Nothing consumes this queue: copies wait here until someone inspects them.
            return {};
    }
};

const logConnectionErrors = (connection: Redis, label: string): Redis => {
    connection.on('error', (error) => logger.warn({ err: error }, `${label} Redis error`));
    return connection;
};

/**
 * Producers fail fast like the API's own client: an add() during a Redis outage rejects at once
 * instead of hanging a request that has already committed its database change.
 */
const createProducerConnection = (): Redis => {
    const connection = new Redis(env.REDIS_URL, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
    });

    return logConnectionErrors(connection, 'Queue producer');
};

/**
 * Workers wait inside a blocking Redis command for the next job, so a lost connection must be
 * retried forever; BullMQ refuses a worker connection whose maxRetriesPerRequest is not null.
 */
export const createWorkerConnection = (): Redis => {
    const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

    return logConnectionErrors(connection, 'Queue worker');
};

/**
 * Queues are created on first use, never at import: unit tests and processes that never enqueue
 * open no Redis socket. Every queue shares one producer connection built from our own ioredis.
 */
export const getQueue = (name: QueueName): Queue => {
    const existing = queues.get(name);

    if (existing !== undefined) {
        return existing;
    }

    if (producerConnection === null) {
        producerConnection = createProducerConnection();
    }

    const queue = new Queue(name, {
        connection: producerConnection,
        defaultJobOptions: defaultJobOptionsFor(name),
    });

    // An EventEmitter 'error' with no listener would crash the process.
    queue.on('error', (error) => logger.warn({ err: error, queue: name }, 'Queue error'));
    queues.set(name, queue);

    return queue;
};

/** Adds one job; a job with the same custom id that already exists is silently ignored. */
export const enqueue = async (
    queueName: QueueName,
    jobName: string,
    data: object,
    options: JobsOptions = {},
): Promise<void> => {
    const added = getQueue(queueName).add(jobName, data, options);

    await withTimeout(added, ENQUEUE_TIMEOUT_MS, `enqueue ${queueName}/${jobName}`);
};

/** QUIT needs a live connection; while reconnecting, disconnect() also stops the retry loop. */
export const closeConnection = async (connection: Redis): Promise<void> => {
    if (connection.status === 'ready') {
        await connection.quit();
        return;
    }

    connection.disconnect();
};

/** BullMQ never closes a connection it was handed, so the shared producer is closed here. */
export const closeQueues = async (): Promise<void> => {
    const open = [...queues.values()];
    queues.clear();

    await Promise.allSettled(open.map((queue) => queue.close()));

    if (producerConnection !== null) {
        const connection = producerConnection;
        producerConnection = null;
        await closeConnection(connection);
    }
};
