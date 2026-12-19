import { describe, expect, it } from 'vitest';

import {
    createStubGateway,
    signWebhookBody,
    verifyWebhookSignature,
} from '../../src/infra/payment/payment-adapter.js';
import { createRazorpayGateway, type FetchFn } from '../../src/infra/payment/razorpay-adapter.js';
import { buildCaptureEvent, signedWebhook } from '../../src/infra/payment/webhook-simulator.js';

const SECRET = 'unit-test-webhook-secret-0001';
const BODY = Buffer.from('{"event": "payment.captured", "payload": {"amount": 245000}}', 'utf8');
const PAYMENT_ID = '019b2f6e-4c2d-7f10-8a3b-5d6e7f809a1b';

interface RecordedCall {
    url: string;
    init: RequestInit;
}

/** A fake fetch that records the request and answers with a fixed status and JSON body. */
const fakeFetch = (status: number, body: unknown, calls: RecordedCall[] = []): FetchFn => {
    return async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
        });
    };
};

const gatewayWith = (fetchFn: FetchFn) => {
    return createRazorpayGateway({ keyId: 'rzp_test_unit', keySecret: 'unit-secret' }, fetchFn);
};

const unavailable = { code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 };

describe('webhook signature', () => {
    it('accepts the HMAC of the exact bytes', () => {
        const signature = signWebhookBody(BODY, SECRET);

        expect(signature).toMatch(/^[0-9a-f]{64}$/);
        expect(verifyWebhookSignature(BODY, signature, SECRET)).toBe(true);
    });

    it('rejects a body with one byte changed and a signature made with another secret', () => {
        const signature = signWebhookBody(BODY, SECRET);
        const tampered = Buffer.from(BODY);
        tampered[tampered.length - 3] = (tampered[tampered.length - 3] ?? 0) ^ 1;

        expect(verifyWebhookSignature(tampered, signature, SECRET)).toBe(false);
        expect(
            verifyWebhookSignature(BODY, signWebhookBody(BODY, 'another-secret-0002'), SECRET),
        ).toBe(false);
    });

    it('rejects missing, short, long and non-hex headers without throwing', () => {
        const signature = signWebhookBody(BODY, SECRET);
        const malformed = [
            undefined,
            '',
            signature.slice(0, 62),
            `${signature}00`,
            'z'.repeat(64),
            signature.toUpperCase(),
        ];

        for (const header of malformed) {
            expect(() => verifyWebhookSignature(BODY, header, SECRET)).not.toThrow();
            expect(verifyWebhookSignature(BODY, header, SECRET)).toBe(false);
        }
    });

    it('signs simulated events so the verifier accepts them unchanged', () => {
        const event = buildCaptureEvent({ orderId: 'order_stub_abc', amountPaise: 245000 });
        const webhook = signedWebhook(event, SECRET);

        expect(verifyWebhookSignature(Buffer.from(webhook.body), webhook.signature, SECRET)).toBe(
            true,
        );
        expect(JSON.parse(webhook.body).payload.payment.entity.amount).toBe(245000);
    });
});

describe('stub gateway', () => {
    it('makes the same order id for the same payment, a new one for another', async () => {
        const gateway = createStubGateway();

        const first = await gateway.createOrder({ amountPaise: 1000, receipt: PAYMENT_ID });
        const again = await gateway.createOrder({ amountPaise: 1000, receipt: PAYMENT_ID });
        const other = await gateway.createOrder({ amountPaise: 1000, receipt: 'another-payment' });

        expect(first.orderId).toMatch(/^order_stub_[0-9a-f]{24}$/);
        expect(first.orderId.length).toBeLessThanOrEqual(40);
        expect(again.orderId).toBe(first.orderId);
        expect(other.orderId).not.toBe(first.orderId);
    });
});

describe('razorpay gateway', () => {
    it('creates an order with Basic auth and integer paise', async () => {
        const calls: RecordedCall[] = [];
        const order = { id: 'order_PK3mX9aLq2vB7c', amount: 245000, currency: 'INR' };
        const gateway = gatewayWith(fakeFetch(200, order, calls));

        const result = await gateway.createOrder({ amountPaise: 245000, receipt: PAYMENT_ID });

        expect(result).toEqual({ orderId: 'order_PK3mX9aLq2vB7c' });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe('https://api.razorpay.com/v1/orders');

        const headers = new Headers(calls[0]?.init.headers);
        const expectedAuth = Buffer.from('rzp_test_unit:unit-secret').toString('base64');
        expect(headers.get('Authorization')).toBe(`Basic ${expectedAuth}`);
        expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
            amount: 245000,
            currency: 'INR',
            receipt: PAYMENT_ID,
        });
        expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    });

    it('answers 503 when Razorpay fails, throttles or refuses the keys', async () => {
        for (const status of [500, 502, 429, 401]) {
            const gateway = gatewayWith(fakeFetch(status, { error: { code: 'SERVER_ERROR' } }));

            await expect(
                gateway.createOrder({ amountPaise: 1000, receipt: PAYMENT_ID }),
            ).rejects.toMatchObject(unavailable);
        }
    });

    it('answers 503 on a timeout or a network failure', async () => {
        const timeout: FetchFn = async () => {
            throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        };
        const offline: FetchFn = async () => {
            throw new TypeError('fetch failed');
        };

        for (const fetchFn of [timeout, offline]) {
            await expect(
                gatewayWith(fetchFn).createOrder({ amountPaise: 1000, receipt: PAYMENT_ID }),
            ).rejects.toMatchObject(unavailable);
        }
    });

    it('refuses an order whose amount differs from the request', async () => {
        const order = { id: 'order_PK3mX9aLq2vB7c', amount: 999, currency: 'INR' };
        const gateway = gatewayWith(fakeFetch(200, order));

        await expect(
            gateway.createOrder({ amountPaise: 1000, receipt: PAYMENT_ID }),
        ).rejects.toMatchObject(unavailable);
    });
});
