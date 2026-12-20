import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { decryptSecret } from '../../shared/secret-box.js';
import { getEntitlements } from './entitlements.service.js';
import {
    resolveWebhookTarget,
    sendToVettedTarget,
    UnsafeWebhookUrlError,
    webhookUrlPolicy,
    type WebhookTarget,
} from './ssrf-guard.js';
import {
    buildDeliveryHeaders,
    classifyDeliveryStatus,
    loadWebhookDelivery,
    WEBHOOK_DELIVER_JOB,
    WEBHOOK_TIMEOUT_MS,
    type WebhookJobData,
} from './webhooks.service.js';

const WEBHOOK_CONCURRENCY = 5;

const jobDataSchema = z.object({ eventId: z.uuid() });

const vetTarget = async (url: string): Promise<WebhookTarget> => {
    try {
        return await resolveWebhookTarget(url, webhookUrlPolicy(env.NODE_ENV));
    } catch (error) {
        // A DNS hiccup may clear on the next attempt; a blocked address never will.
        if (error instanceof UnsafeWebhookUrlError && error.reason !== 'UNRESOLVED') {
            throw new UnrecoverableError(`Webhook URL refused: ${error.message}`);
        }

        throw error;
    }
};

const readSecret = (stored: string): string => {
    try {
        return decryptSecret(stored, env.WEBHOOK_SECRET_ENC_KEY);
    } catch {
        throw new UnrecoverableError('Stored webhook secret cannot be decrypted');
    }
};

/**
 * Sends one event to the operator's endpoint. The plan, URL and secret are re-read here, and
 * the URL is vetted again right before connecting, so DNS changed since saving cannot point
 * the request at an internal address.
 */
export const runWebhookDelivery = async (data: WebhookJobData): Promise<string> => {
    const delivery = await loadWebhookDelivery(data.eventId);

    if (delivery === null) {
        throw new UnrecoverableError(`Event ${data.eventId} not found`);
    }

    if (delivery.payload === null) {
        throw new UnrecoverableError(`Event ${data.eventId} is not a webhook event`);
    }

    if (delivery.webhookUrl === null || delivery.webhookSecretEnc === null) {
        return 'skipped: no webhook endpoint saved';
    }

    const entitlements = await getEntitlements(delivery.operatorOrgId);

    if (entitlements?.plan !== 'PRO') {
        return 'skipped: operator is not on the Pro plan';
    }

    const target = await vetTarget(delivery.webhookUrl);
    const secret = readSecret(delivery.webhookSecretEnc);
    const body = JSON.stringify(delivery.payload);

    const status = await sendToVettedTarget(target, {
        headers: buildDeliveryHeaders(data.eventId, secret, body, Date.now()),
        body,
        timeoutMs: WEBHOOK_TIMEOUT_MS,
    });

    switch (classifyDeliveryStatus(status)) {
        case 'delivered':
            return `delivered ${data.eventId} (HTTP ${status})`;
        case 'retry':
            throw new Error(`Webhook receiver answered HTTP ${status}`);
        case 'give-up':
            throw new UnrecoverableError(`Webhook receiver refused with HTTP ${status}`);
    }
};

export const processWebhookJob = async (job: Job): Promise<string> => {
    if (job.name !== WEBHOOK_DELIVER_JOB) {
        throw new UnrecoverableError(`Unknown webhook job "${job.name}"`);
    }

    const parsed = jobDataSchema.safeParse(job.data);

    if (!parsed.success) {
        throw new UnrecoverableError(`Job ${job.id} has invalid data: ${parsed.error.message}`);
    }

    return runWebhookDelivery(parsed.data);
};

export const createWebhooksWorker = (connection: Redis): Worker => {
    return new Worker('webhooks-out', processWebhookJob, {
        connection,
        concurrency: WEBHOOK_CONCURRENCY,
    });
};
