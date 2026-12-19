import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import {
    expirePayment,
    PAYMENT_EXPIRY_JOB,
    type PaymentExpiryJobData,
} from './payments.service.js';

const BILLING_TIMER_CONCURRENCY = 2;

const expiryDataSchema = z.object({ paymentId: z.uuid() });

/** Expires a checkout nobody paid; a capture that won the row lock first makes this a no-op. */
export const runPaymentExpiry = async (data: PaymentExpiryJobData): Promise<string> => {
    const expired = await expirePayment(data.paymentId);

    if (!expired) {
        return 'skipped: payment already captured or expired';
    }

    return `expired payment ${data.paymentId}`;
};

export const processBillingTimer = async (job: Job): Promise<string> => {
    if (job.name !== PAYMENT_EXPIRY_JOB) {
        throw new UnrecoverableError(`Unknown billing timer "${job.name}"`);
    }

    // Job data is JSON from Redis (Bull Board can add jobs by hand); bad data never heals.
    const parsed = expiryDataSchema.safeParse(job.data);

    if (!parsed.success) {
        throw new UnrecoverableError(`Job ${job.id} has invalid data: ${parsed.error.message}`);
    }

    return runPaymentExpiry(parsed.data);
};

export const createBillingTimersWorker = (connection: Redis): Worker => {
    return new Worker('billing-timers', processBillingTimer, {
        connection,
        concurrency: BILLING_TIMER_CONCURRENCY,
    });
};
