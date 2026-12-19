import { setTimeout as sleep } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import {
    signedCaptureWebhook,
    type SignedWebhook,
} from '../../src/infra/payment/webhook-simulator.js';
import { getQueue } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { expirePayment } from '../../src/modules/billing/payments.service.js';
import { createLogger } from '../../src/shared/logger.js';
import { createBookingYard, type BookingYard } from '../helpers/booking-fixtures.js';
import { ownerPool } from '../helpers/db-fixtures.js';
import {
    captureCounts,
    pairBalance,
    postCheckout,
    seedCharge,
    sendWebhook,
} from '../helpers/payment-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

const AMOUNT_PAISE = 72_500;

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    // Test Redis (database 1) only: receipt, email and expiry jobs queued with no worker running.
    for (const name of ['documents', 'emails', 'billing-timers'] as const) {
        await getQueue(name).obliterate({ force: true });
    }

    await closeRedis();
});

interface OpenCheckout {
    yard: BookingYard;
    paymentId: string;
    webhook: SignedWebhook;
}

/** A carrier owing 725 rupees, an open checkout, and the signed capture Razorpay would send. */
const openCheckout = async (): Promise<OpenCheckout> => {
    const yard = await createBookingYard();
    await seedCharge(yard, AMOUNT_PAISE);

    const response = await postCheckout(app, yard.dispatcher, yard.operatorId);
    expect(response.status).toBe(201);

    const webhook = signedCaptureWebhook({
        orderId: response.body.data.orderId,
        amountPaise: AMOUNT_PAISE,
    });

    return { yard, paymentId: response.body.data.paymentId, webhook };
};

// Every blocked row-lock request shows up as exactly one ungranted lock in pg_locks.
const waitingLockCount = async (): Promise<number> => {
    const result = await ownerPool.query<{ waiting: number }>(
        'SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted',
    );
    return result.rows[0]?.waiting ?? 0;
};

/** Polls every 20 ms for up to 3 s. */
const waitForWaiters = async (expected: number, label: string): Promise<void> => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
        if ((await waitingLockCount()) === expected) {
            return;
        }

        await sleep(20);
    }

    throw new Error(`Timed out waiting for ${label}`);
};

const unbalancedJournals = async (paymentId: string): Promise<number> => {
    const rows = await prisma.$queryRaw<{ unbalanced: number }[]>`
        SELECT count(*)::int AS unbalanced
          FROM (SELECT le.event_id
                  FROM ledger_entries le
                  JOIN appointment_events e ON e.id = le.event_id
                 WHERE e.payment_id = ${paymentId}::uuid
                 GROUP BY le.event_id
                HAVING SUM(CASE le.direction WHEN 'DEBIT' THEN le.amount_paise
                                             ELSE -le.amount_paise END) <> 0) AS broken
    `;
    return rows[0]?.unbalanced ?? -1;
};

/** The single terminal outcome every interleaving must reach. */
const expectSettledOnce = async (checkout: OpenCheckout): Promise<void> => {
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: checkout.paymentId } });

    expect(payment.status).toBe('CAPTURED');
    expect(await captureCounts(checkout.paymentId)).toEqual({ events: 1, lines: 2 });
    expect(await unbalancedJournals(checkout.paymentId)).toBe(0);
    expect(await pairBalance(checkout.yard)).toBe(0);
};

/**
 * Holds the payment row like a slow transaction elsewhere, starts `first`, waits until it is
 * queued on the row, starts `second`, waits again, then releases: the row lock decides the order.
 */
const raceOnPaymentRow = async <A, B>(
    paymentId: string,
    first: () => Promise<A>,
    second: () => Promise<B>,
): Promise<[Awaited<A>, Awaited<B>]> => {
    const holder = await ownerPool.connect();
    let firstResult: Promise<A>;
    let secondResult: Promise<B>;

    try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM payments WHERE id = $1 FOR UPDATE', [paymentId]);

        firstResult = first();
        await waitForWaiters(1, 'the first contender to queue');

        secondResult = second();
        await waitForWaiters(2, 'the second contender to queue');

        await holder.query('COMMIT');
    } catch (error) {
        await holder.query('ROLLBACK');
        throw error;
    } finally {
        holder.release();
    }

    return Promise.all([firstResult, secondResult]);
};

describe('race 7.5: payment capture versus expiry', () => {
    it('posts exactly one journal for ten parallel deliveries of the same capture', async () => {
        const checkout = await openCheckout();

        const responses = await Promise.all(
            Array.from({ length: 10 }, () => sendWebhook(app, checkout.webhook)),
        );

        // Every delivery is acknowledged, so Razorpay stops retrying; only one moved money.
        expect(responses.map((response) => response.status)).toEqual(Array(10).fill(200));
        await expectSettledOnce(checkout);
    });

    it('expiry first, capture second: the late capture still settles exactly once', async () => {
        const checkout = await openCheckout();

        const [expired, captureStatus] = await raceOnPaymentRow(
            checkout.paymentId,
            () => expirePayment(checkout.paymentId),
            () => sendWebhook(app, checkout.webhook).then((response) => response.status),
        );

        expect(expired).toBe(true);
        expect(captureStatus).toBe(200);
        await expectSettledOnce(checkout);
    });

    it('capture first, expiry second: the expiry finds nothing to expire', async () => {
        const checkout = await openCheckout();

        const [captureStatus, expired] = await raceOnPaymentRow(
            checkout.paymentId,
            () => sendWebhook(app, checkout.webhook).then((response) => response.status),
            () => expirePayment(checkout.paymentId),
        );

        expect(captureStatus).toBe(200);
        expect(expired).toBe(false);
        await expectSettledOnce(checkout);
    });
});
