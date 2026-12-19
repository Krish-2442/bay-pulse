import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { signWebhookBody } from '../../src/infra/payment/payment-adapter.js';
import { signedWebhook } from '../../src/infra/payment/webhook-simulator.js';
import { createLogger } from '../../src/shared/logger.js';

// No database or Redis here: every request below is answered before the capture step.
const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

const WEBHOOK_PATH = '/api/v1/webhooks/razorpay';

const postWebhook = (body: string, signature?: string) => {
    const call = request(app).post(WEBHOOK_PATH).set('Content-Type', 'application/json');

    if (signature !== undefined) {
        call.set('X-Razorpay-Signature', signature);
    }

    return call.send(body);
};

describe('razorpay webhook guard', () => {
    it('refuses a request without a signature', async () => {
        const response = await postWebhook('{"event":"payment.captured"}');

        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('refuses a body changed after signing, and short or non-hex signatures, with 400', async () => {
        const webhook = signedWebhook({ event: 'refund.created', payload: { amount: 245000 } });
        const tampered = webhook.body.replace('245000', '245001');
        const attempts = [
            postWebhook(tampered, webhook.signature),
            postWebhook(webhook.body, webhook.signature.slice(0, 62)),
            postWebhook(webhook.body, 'z'.repeat(64)),
        ];

        for (const response of await Promise.all(attempts)) {
            // 400, never a 500 from timingSafeEqual's length RangeError.
            expect(response.status).toBe(400);
            expect(response.body.error.code).toBe('VALIDATION_FAILED');
        }
    });

    it('refuses a correctly signed body that is not JSON', async () => {
        const body = 'not json at all';
        const signature = signWebhookBody(body, env.RAZORPAY_WEBHOOK_SECRET);

        const response = await postWebhook(body, signature);

        expect(response.status).toBe(400);
    });

    it('acknowledges signed events it does not handle, so Razorpay stops retrying', async () => {
        const webhook = signedWebhook({ event: 'refund.created', payload: {} });

        const response = await postWebhook(webhook.body, webhook.signature);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true, data: { received: true } });
    });

    it('verifies the exact bytes: the same JSON with different spacing fails', async () => {
        const webhook = signedWebhook({ event: 'refund.created', payload: {} });
        const respaced = JSON.stringify(JSON.parse(webhook.body), null, 2);

        const response = await postWebhook(respaced, webhook.signature);

        expect(response.status).toBe(400);
    });
});
