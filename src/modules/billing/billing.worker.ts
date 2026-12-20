import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import {
    expirePayment,
    PAYMENT_EXPIRY_JOB,
    type PaymentExpiryJobData,
} from './payments.service.js';
import {
    RENEWAL_REMINDER_JOB,
    runRenewalReminder,
    runSubscriptionExpiry,
    SUBSCRIPTION_EXPIRY_JOB,
} from './subscriptions.service.js';

const BILLING_TIMER_CONCURRENCY = 2;

const expiryDataSchema = z.object({ paymentId: z.uuid() });
const subscriptionDataSchema = z.object({ subscriptionId: z.uuid() });

/** Expires a checkout nobody paid; a capture that won the row lock first makes this a no-op. */
export const runPaymentExpiry = async (data: PaymentExpiryJobData): Promise<string> => {
    const expired = await expirePayment(data.paymentId);

    if (!expired) {
        return 'skipped: payment already captured or expired';
    }

    return `expired payment ${data.paymentId}`;
};

// Job data is JSON from Redis (Bull Board can add jobs by hand); bad data never heals.
const parseJobData = <T>(schema: z.ZodType<T>, job: Job): T => {
    const parsed = schema.safeParse(job.data);

    if (!parsed.success) {
        throw new UnrecoverableError(`Job ${job.id} has invalid data: ${parsed.error.message}`);
    }

    return parsed.data;
};

export const processBillingTimer = async (job: Job): Promise<string> => {
    switch (job.name) {
        case PAYMENT_EXPIRY_JOB:
            return runPaymentExpiry(parseJobData(expiryDataSchema, job));
        case RENEWAL_REMINDER_JOB:
            return runRenewalReminder(parseJobData(subscriptionDataSchema, job));
        case SUBSCRIPTION_EXPIRY_JOB:
            return runSubscriptionExpiry(parseJobData(subscriptionDataSchema, job));
        default:
            throw new UnrecoverableError(`Unknown billing timer "${job.name}"`);
    }
};

export const createBillingTimersWorker = (connection: Redis): Worker => {
    return new Worker('billing-timers', processBillingTimer, {
        connection,
        concurrency: BILLING_TIMER_CONCURRENCY,
    });
};
