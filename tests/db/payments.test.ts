import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { carrierMoneyUrl } from '../../src/infra/mail/email-links.js';
import { signedCaptureWebhook, signedWebhook } from '../../src/infra/payment/webhook-simulator.js';
import {
    emailJobId,
    paymentExpiryJobId,
    paymentReceiptEmailSource,
    receiptJobId,
} from '../../src/infra/queue/job-ids.js';
import { getQueue } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { deleteObject, ensureBucket } from '../../src/infra/storage/s3-client.js';
import { expirePayment } from '../../src/modules/billing/payments.service.js';
import { receiptObjectKey } from '../../src/modules/documents/document-keys.js';
import { runReceiptJob } from '../../src/modules/documents/documents.worker.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import { createBookingYard, newIdempotencyKey, type Member } from '../helpers/booking-fixtures.js';
import {
    captureCounts,
    pairBalance,
    postCheckout,
    seedCharge,
    sendWebhook,
    WEBHOOK_PATH,
} from '../helpers/payment-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

// Every receipt this file uploads, deleted from Floci at the end so reruns start clean.
const storedKeys: string[] = [];

beforeAll(async () => {
    await redis.connect();
    await ensureBucket();
});

afterAll(async () => {
    for (const key of storedKeys) {
        await deleteObject(key);
    }

    // Test Redis (database 1) only: drops the jobs this file queued with no worker running.
    for (const name of ['documents', 'emails', 'billing-timers'] as const) {
        await getQueue(name).obliterate({ force: true });
    }

    await closeRedis();
});

interface CheckoutData {
    paymentId: string;
    orderId: string;
    amountPaise: number;
    keyId: string;
}

/** A yard whose carrier owes `amountPaise`, plus the 201 checkout that will settle it. */
const yardWithCheckout = async (amountPaise: number) => {
    const yard = await createBookingYard();
    await seedCharge(yard, amountPaise);

    const response = await postCheckout(app, yard.dispatcher, yard.operatorId);
    expect(response.status).toBe(201);

    return { yard, checkout: response.body.data as CheckoutData };
};

const getReceipt = (member: Member, paymentId: string) => {
    return request(app)
        .get(`/api/v1/payments/${paymentId}/receipt`)
        .set('Authorization', member.bearer);
};

const listPayments = (member: Member, query = '') => {
    return request(app).get(`/api/v1/payments${query}`).set('Authorization', member.bearer);
};

describe('payment checkout', () => {
    it('creates one order for the full balance, replays the key and reuses the order', async () => {
        const yard = await createBookingYard();
        await seedCharge(yard, 72_500);
        const key = newIdempotencyKey();

        const first = await postCheckout(app, yard.dispatcher, yard.operatorId, key);
        const replay = await postCheckout(app, yard.dispatcher, yard.operatorId, key);
        const reused = await postCheckout(app, yard.dispatcher, yard.operatorId);

        expect(first.status).toBe(201);
        expect(first.body.data).toMatchObject({ amountPaise: 72_500, keyId: env.RAZORPAY_KEY_ID });
        expect(first.body.data.orderId).toMatch(/^order_stub_[0-9a-f]{24}$/);

        // Same key: the saved answer comes back without running the checkout again.
        expect(replay.status).toBe(201);
        expect(replay.headers['idempotent-replayed']).toBe('true');
        expect(replay.body.data).toEqual(first.body.data);

        // New key, same balance: the open order is reused instead of creating a second one.
        expect(reused.status).toBe(200);
        expect(reused.body.data).toEqual(first.body.data);

        const payments = await prisma.payment.findMany({
            where: { appointment: { carrierOrgId: yard.carrierId } },
        });
        expect(payments).toHaveLength(1);
        expect(payments[0]?.status).toBe('CREATED');

        const timer = await getQueue('billing-timers').getJob(
            paymentExpiryJobId(first.body.data.paymentId),
        );
        expect(timer?.name).toBe('payment-expiry');
        expect(timer?.opts.delay).toBe(30 * 60_000);
    });

    it('gives six simultaneous checkouts with different keys the same single order', async () => {
        const yard = await createBookingYard();
        await seedCharge(yard, 64_000);

        const responses = await Promise.all(
            Array.from({ length: 6 }, () => postCheckout(app, yard.dispatcher, yard.operatorId)),
        );
        const statuses = responses.map((response) => response.status).sort();
        const orderIds = new Set(responses.map((response) => response.body.data.orderId as string));
        const payments = await prisma.payment.findMany({
            where: { appointment: { carrierOrgId: yard.carrierId } },
        });

        expect(statuses).toEqual([200, 200, 200, 200, 200, 201]);
        expect(orderIds.size).toBe(1);
        expect(payments).toHaveLength(1);
        expect(payments[0]).toMatchObject({ status: 'CREATED', amountPaise: 64_000 });
        expect(orderIds.has(payments[0]?.gatewayOrderId ?? '')).toBe(true);
    });

    it('starts a new order after the balance grows and expires the stale one', async () => {
        const { yard, checkout } = await yardWithCheckout(10_000);
        await seedCharge(yard, 5_000, 'PO-LATER');

        const second = await postCheckout(app, yard.dispatcher, yard.operatorId);

        expect(second.status).toBe(201);
        expect(second.body.data.amountPaise).toBe(15_000);
        expect(second.body.data.paymentId).not.toBe(checkout.paymentId);

        const stale = await prisma.payment.findUniqueOrThrow({ where: { id: checkout.paymentId } });
        expect(stale.status).toBe('EXPIRED');
    });

    it('refuses when nothing is owed, for an unknown operator and for operator staff', async () => {
        const yard = await createBookingYard();

        const nothingDue = await postCheckout(app, yard.dispatcher, yard.operatorId);
        const unknownOperator = await postCheckout(app, yard.dispatcher, newId());
        const asAdmin = await postCheckout(app, yard.admin, yard.operatorId);
        const asClerk = await postCheckout(app, yard.clerk, yard.operatorId);

        expect(nothingDue.status).toBe(409);
        expect(nothingDue.body.error.code).toBe('NOTHING_DUE');
        expect(unknownOperator.status).toBe(404);
        expect(asAdmin.status).toBe(403);
        expect(asClerk.status).toBe(403);
    });
});

describe('signed webhook capture', () => {
    it('captures once, settles the balance and queues the receipt and email once', async () => {
        const { yard, checkout } = await yardWithCheckout(72_500);
        const webhook = signedCaptureWebhook({
            orderId: checkout.orderId,
            amountPaise: checkout.amountPaise,
        });

        const response = await sendWebhook(app, webhook);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true, data: { received: true } });

        const payment = await prisma.payment.findUniqueOrThrow({
            where: { id: checkout.paymentId },
        });
        const event = await prisma.appointmentEvent.findUniqueOrThrow({
            where: { paymentId: checkout.paymentId },
            include: { ledgerEntries: { orderBy: { id: 'asc' } } },
        });

        expect(payment.status).toBe('CAPTURED');
        expect(payment.method).toBe('UPI');
        expect(payment.gatewayPaymentId).toMatch(/^pay_sim_/);
        // Database transaction time for both, so the payment and its journal share one instant.
        expect(payment.capturedAt?.getTime()).toBe(event.occurredAt.getTime());
        expect(event.appointmentId).toBe(payment.appointmentId);
        expect(
            event.ledgerEntries.map((line) => [line.account, line.direction, line.amountPaise]),
        ).toEqual([
            ['GATEWAY_CLEARING', 'DEBIT', 72_500],
            ['CARRIER_RECEIVABLE', 'CREDIT', 72_500],
        ]);
        expect(await pairBalance(yard)).toBe(0);

        const emailId = emailJobId(paymentReceiptEmailSource(payment.id), yard.dispatcher.userId);
        const emailJob = await getQueue('emails').getJob(emailId);
        expect(emailJob?.data.template).toBe('payment-receipt');
        expect(emailJob?.data.data.paymentUrl).toBe(carrierMoneyUrl());
        expect(await getQueue('documents').getJob(receiptJobId(payment.id))).toBeDefined();
        expect(
            await getQueue('billing-timers').getJob(paymentExpiryJobId(payment.id)),
        ).toBeUndefined();

        // A replay of the exact delivery changes nothing and queues nothing again.
        await emailJob?.remove();
        const replay = await sendWebhook(app, webhook);

        expect(replay.status).toBe(200);
        expect(await captureCounts(payment.id)).toEqual({ events: 1, lines: 2 });
        expect(await getQueue('emails').getJob(emailId)).toBeUndefined();
        expect(await pairBalance(yard)).toBe(0);
    });

    it('captures through order.paid with the card method', async () => {
        const { yard, checkout } = await yardWithCheckout(40_000);
        const webhook = signedCaptureWebhook({
            event: 'order.paid',
            orderId: checkout.orderId,
            amountPaise: checkout.amountPaise,
            method: 'card',
        });

        const response = await sendWebhook(app, webhook);
        const payment = await prisma.payment.findUniqueOrThrow({
            where: { id: checkout.paymentId },
        });

        expect(response.status).toBe(200);
        expect(payment.status).toBe('CAPTURED');
        expect(payment.method).toBe('CARD');
        expect(await pairBalance(yard)).toBe(0);
    });

    it('posts nothing when the amount does not match the payment', async () => {
        const { yard, checkout } = await yardWithCheckout(72_500);
        const webhook = signedCaptureWebhook({ orderId: checkout.orderId, amountPaise: 72_499 });

        const response = await sendWebhook(app, webhook);
        const payment = await prisma.payment.findUniqueOrThrow({
            where: { id: checkout.paymentId },
        });

        expect(response.status).toBe(200);
        expect(payment.status).toBe('CREATED');
        expect(await captureCounts(checkout.paymentId)).toEqual({ events: 0, lines: 0 });
        expect(await pairBalance(yard)).toBe(72_500);
    });

    it('still captures a payment that expired before Razorpay reported it', async () => {
        const { yard, checkout } = await yardWithCheckout(30_000);

        expect(await expirePayment(checkout.paymentId)).toBe(true);
        expect(await expirePayment(checkout.paymentId)).toBe(false);

        const webhook = signedCaptureWebhook({
            orderId: checkout.orderId,
            amountPaise: checkout.amountPaise,
        });
        const response = await sendWebhook(app, webhook);
        const payment = await prisma.payment.findUniqueOrThrow({
            where: { id: checkout.paymentId },
        });

        expect(response.status).toBe(200);
        expect(payment.status).toBe('CAPTURED');
        expect(await captureCounts(checkout.paymentId)).toEqual({ events: 1, lines: 2 });
        expect(await pairBalance(yard)).toBe(0);
    });

    it('refuses a body changed after signing and leaves the payment open', async () => {
        const { checkout } = await yardWithCheckout(20_000);
        const webhook = signedCaptureWebhook({
            orderId: checkout.orderId,
            amountPaise: checkout.amountPaise,
        });
        const tampered = {
            body: webhook.body.replace('"upi"', '"UPI"'),
            signature: webhook.signature,
        };

        const response = await sendWebhook(app, tampered);
        const payment = await prisma.payment.findUniqueOrThrow({
            where: { id: checkout.paymentId },
        });

        expect(response.status).toBe(400);
        expect(payment.status).toBe('CREATED');
    });

    it('acknowledges an order BayPulse never created without touching anything', async () => {
        const webhook = signedWebhook({
            event: 'payment.captured',
            payload: {
                payment: {
                    entity: {
                        id: 'pay_sim_unknown',
                        order_id: 'order_from_elsewhere',
                        amount: 1_000,
                        currency: 'INR',
                        method: 'upi',
                    },
                },
            },
        });

        const response = await request(app)
            .post(WEBHOOK_PATH)
            .set('Content-Type', 'application/json')
            .set('X-Razorpay-Signature', webhook.signature)
            .send(webhook.body);

        expect(response.status).toBe(200);
    });
});

describe('payment list', () => {
    it('pages newest first and shows each tenant only its own payments', async () => {
        const { yard, checkout: first } = await yardWithCheckout(10_000);
        const captured = await sendWebhook(
            app,
            signedCaptureWebhook({ orderId: first.orderId, amountPaise: first.amountPaise }),
        );
        expect(captured.status).toBe(200);

        await seedCharge(yard, 20_000, 'PO-SECOND');
        const second = await postCheckout(app, yard.dispatcher, yard.operatorId);
        expect(second.status).toBe(201);

        const pageOne = await listPayments(yard.dispatcher, '?limit=1');
        expect(pageOne.status).toBe(200);
        expect(pageOne.body.data.items.map((item: { id: string }) => item.id)).toEqual([
            second.body.data.paymentId,
        ]);
        expect(pageOne.body.data.nextCursor).toBe(second.body.data.paymentId);

        const pageTwo = await listPayments(
            yard.dispatcher,
            `?limit=1&cursor=${pageOne.body.data.nextCursor}`,
        );
        expect(pageTwo.body.data.items[0]).toMatchObject({
            id: first.paymentId,
            status: 'CAPTURED',
            method: 'UPI',
            amountPaise: 10_000,
            operatorOrgId: yard.operatorId,
            carrierOrgId: yard.carrierId,
        });
        expect(pageTwo.body.data.nextCursor).toBeNull();

        const asOperator = await listPayments(yard.admin);
        expect(asOperator.body.data.items).toHaveLength(2);

        const otherYard = await createBookingYard();
        const asOtherCarrier = await listPayments(otherYard.dispatcher);
        const asClerk = await listPayments(yard.clerk);

        expect(asOtherCarrier.body.data.items).toEqual([]);
        expect(asClerk.status).toBe(403);
    });
});

describe('payment receipt', () => {
    it('answers 409 before capture, 202 while rendering, then a working PDF link', async () => {
        const { yard, checkout } = await yardWithCheckout(72_500);

        const beforeCapture = await getReceipt(yard.dispatcher, checkout.paymentId);
        expect(beforeCapture.status).toBe(409);
        expect(beforeCapture.body.error.code).toBe('INVALID_STATE');

        const webhook = signedCaptureWebhook({
            orderId: checkout.orderId,
            amountPaise: checkout.amountPaise,
        });
        expect((await sendWebhook(app, webhook)).status).toBe(200);

        // The capture queued the render after COMMIT; remove it to prove the download self-heals.
        const documents = getQueue('documents');
        await (await documents.getJob(receiptJobId(checkout.paymentId)))?.remove();

        const pending = await getReceipt(yard.dispatcher, checkout.paymentId);
        expect(pending.status).toBe(202);
        expect(pending.body.data).toEqual({ status: 'GENERATING' });
        expect((await documents.getJob(receiptJobId(checkout.paymentId)))?.name).toBe('receipt');

        const key = receiptObjectKey(checkout.paymentId);
        storedKeys.push(key);
        await expect(runReceiptJob({ paymentId: checkout.paymentId })).resolves.toBe(
            `uploaded ${key}`,
        );

        for (const member of [yard.dispatcher, yard.admin]) {
            const ready = await getReceipt(member, checkout.paymentId);
            expect(ready.status).toBe(200);
            expect(ready.body.data.expiresIn).toBe(900);
        }

        // A real HTTP download with no AWS credentials: the signature is the only permission.
        const ready = await getReceipt(yard.dispatcher, checkout.paymentId);
        const download = await fetch(ready.body.data.url);
        const bytes = Buffer.from(await download.arrayBuffer());

        expect(download.status).toBe(200);
        expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    it('hides receipts from other tenants and from gate clerks', async () => {
        const { yard, checkout } = await yardWithCheckout(15_000);
        const otherYard = await createBookingYard();

        const otherCarrier = await getReceipt(otherYard.dispatcher, checkout.paymentId);
        const otherOperator = await getReceipt(otherYard.admin, checkout.paymentId);
        const clerk = await getReceipt(yard.clerk, checkout.paymentId);

        // Cross-tenant ids answer exactly like unknown ids, so existence never leaks.
        expect(otherCarrier.status).toBe(404);
        expect(otherOperator.status).toBe(404);
        expect(clerk.status).toBe(403);
    });
});
