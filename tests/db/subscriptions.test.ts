import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import {
    signedCaptureWebhook,
    type SignedWebhook,
} from '../../src/infra/payment/webhook-simulator.js';
import {
    emailJobId,
    paymentExpiryJobId,
    renewalReminderJobId,
    subscriptionExpiryJobId,
    subscriptionNoticeEmailSource,
} from '../../src/infra/queue/job-ids.js';
import { getQueue } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { entitlementsKey } from '../../src/modules/billing/entitlements.service.js';
import {
    PRO_PRICE_PAISE,
    runRenewalReminder,
    runSubscriptionExpiry,
} from '../../src/modules/billing/subscriptions.service.js';
import { createLogger } from '../../src/shared/logger.js';
import { createBookingYard, newIdempotencyKey, type Member } from '../helpers/booking-fixtures.js';
import { sendWebhook } from '../helpers/payment-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

const DAY_MS = 24 * 60 * 60 * 1000;

interface CheckoutData {
    paymentId: string;
    orderId: string;
    amountPaise: number;
    keyId: string;
}

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    // Test Redis (database 1) only: drops the jobs this file queued with no worker running.
    for (const name of ['emails', 'billing-timers'] as const) {
        await getQueue(name).obliterate({ force: true });
    }

    await closeRedis();
});

const postProCheckout = (member: Member, key: string = newIdempotencyKey()) => {
    return request(app)
        .post('/api/v1/billing/checkout')
        .set('Authorization', member.bearer)
        .set('Idempotency-Key', key)
        .send({ plan: 'PRO' });
};

const getSubscription = (member: Member) => {
    return request(app).get('/api/v1/billing/subscription').set('Authorization', member.bearer);
};

const putEndpoint = (member: Member, url: string) => {
    return request(app)
        .put('/api/v1/webhook-endpoint')
        .set('Authorization', member.bearer)
        .send({ url });
};

const captureWebhookFor = (checkout: CheckoutData): SignedWebhook => {
    return signedCaptureWebhook({ orderId: checkout.orderId, amountPaise: checkout.amountPaise });
};

/** A 201 Pro checkout paid through the signed webhook; returns the checkout and its subscription. */
const payForPro = async (member: Member) => {
    const response = await postProCheckout(member);
    expect(response.status).toBe(201);

    const checkout = response.body.data as CheckoutData;
    expect((await sendWebhook(app, captureWebhookFor(checkout))).status).toBe(200);

    const payment = await prisma.payment.findUniqueOrThrow({
        where: { id: checkout.paymentId },
        select: { subscriptionId: true },
    });

    return { checkout, subscriptionId: payment.subscriptionId ?? '' };
};

describe('Pro checkout', () => {
    it('creates one order for the Pro price, replays the key and reuses the open order', async () => {
        const yard = await createBookingYard();
        const key = newIdempotencyKey();

        const first = await postProCheckout(yard.admin, key);
        const replay = await postProCheckout(yard.admin, key);
        const reused = await postProCheckout(yard.admin);

        expect(first.status).toBe(201);
        expect(first.body.data.amountPaise).toBe(PRO_PRICE_PAISE);
        expect(replay.status).toBe(201);
        expect(replay.headers['idempotent-replayed']).toBe('true');
        expect(replay.body.data).toEqual(first.body.data);
        expect(reused.status).toBe(200);
        expect(reused.body.data).toEqual(first.body.data);

        const payments = await prisma.payment.findMany({
            where: { subscription: { organizationId: yard.operatorId } },
            include: { subscription: true },
        });
        expect(payments).toHaveLength(1);
        expect(payments[0]?.status).toBe('CREATED');
        // No period until the money arrives.
        expect(payments[0]?.subscription?.periodStart).toBeNull();

        const timer = await getQueue('billing-timers').getJob(
            paymentExpiryJobId(first.body.data.paymentId),
        );
        expect(timer?.name).toBe('payment-expiry');
    });

    it('is for operator admins only', async () => {
        const yard = await createBookingYard();

        expect((await postProCheckout(yard.dispatcher)).status).toBe(403);
        expect((await postProCheckout(yard.clerk)).status).toBe(403);
        expect((await getSubscription(yard.clerk)).status).toBe(403);
    });
});

describe('Pro activation through the signed webhook', () => {
    it('starts a 30-day period, drops the cached plan and schedules both timers', async () => {
        const yard = await createBookingYard();

        const before = await getSubscription(yard.admin);
        expect(before.body.data).toMatchObject({ plan: 'FREE', status: 'NONE', paidThrough: null });
        // The request above cached the Free plan.
        expect(await redis.get(entitlementsKey(yard.operatorId))).not.toBeNull();

        const response = await postProCheckout(yard.admin);
        const checkout = response.body.data as CheckoutData;
        const webhook = captureWebhookFor(checkout);

        expect((await sendWebhook(app, webhook)).status).toBe(200);
        expect(await redis.get(entitlementsKey(yard.operatorId))).toBeNull();

        const payment = await prisma.payment.findUniqueOrThrow({
            where: { id: checkout.paymentId },
            include: { subscription: true },
        });
        const period = payment.subscription;
        expect(payment.status).toBe('CAPTURED');
        expect(period?.periodStart).not.toBeNull();
        expect((period?.periodEnd?.getTime() ?? 0) - (period?.periodStart?.getTime() ?? 0)).toBe(
            30 * DAY_MS,
        );

        const after = await getSubscription(yard.admin);
        expect(after.status).toBe(200);
        expect(after.body.data).toMatchObject({
            plan: 'PRO',
            status: 'ACTIVE',
            pricePaise: PRO_PRICE_PAISE,
            limits: { requestsPerMinute: 600, facilities: null, activeDoorsPerFacility: null },
            usage: { facilities: 1, activeDoors: 2 },
            features: { outboundWebhooks: true, monthlyStatements: true },
            webhookEndpoint: null,
        });

        const subscriptionId = period?.id ?? '';
        const timers = getQueue('billing-timers');
        const reminder = await timers.getJob(renewalReminderJobId(subscriptionId));
        const expiry = await timers.getJob(subscriptionExpiryJobId(subscriptionId));
        expect(reminder?.opts.delay).toBeGreaterThan(26 * DAY_MS);
        // A minute of slack: the period comes from the database clock, the delay from the app's.
        expect(reminder?.opts.delay).toBeLessThanOrEqual(27 * DAY_MS + 60_000);
        expect(expiry?.opts.delay).toBeGreaterThan(29 * DAY_MS);
        expect(await timers.getJob(paymentExpiryJobId(checkout.paymentId))).toBeUndefined();

        const source = subscriptionNoticeEmailSource('ACTIVATED', subscriptionId);
        const email = await getQueue('emails').getJob(emailJobId(source, yard.admin.userId));
        expect(email?.data).toMatchObject({
            template: 'subscription-notice',
            data: { notice: 'ACTIVATED' },
        });

        // A replayed delivery changes nothing.
        const replay = await sendWebhook(app, webhook);
        const unchanged = await prisma.subscription.findUniqueOrThrow({
            where: { id: subscriptionId },
        });
        expect(replay.status).toBe(200);
        expect(unchanged.periodEnd).toEqual(period?.periodEnd);

        await expect(runSubscriptionExpiry({ subscriptionId })).rejects.toThrow('not ended yet');
    });

    it('extends from the end of the paid period when the admin pays early', async () => {
        const yard = await createBookingYard();

        const first = await payForPro(yard.admin);
        const second = await payForPro(yard.admin);

        const [current, next] = await Promise.all([
            prisma.subscription.findUniqueOrThrow({ where: { id: first.subscriptionId } }),
            prisma.subscription.findUniqueOrThrow({ where: { id: second.subscriptionId } }),
        ]);
        expect(next.periodStart).toEqual(current.periodEnd);

        const view = await getSubscription(yard.admin);
        expect(view.body.data.currentPeriod.endsAt).toBe(current.periodEnd?.toISOString());
        expect(view.body.data.paidThrough).toBe(next.periodEnd?.toISOString());

        // The first period's timers see the renewal and stand down.
        expect(await runRenewalReminder({ subscriptionId: first.subscriptionId })).toMatch(
            /^skipped/,
        );
        expect(await runSubscriptionExpiry({ subscriptionId: first.subscriptionId })).toMatch(
            /^skipped/,
        );
    });
});

describe('Pro expiry', () => {
    it('downgrades to Free without deleting facilities, doors or the saved endpoint', async () => {
        const yard = await createBookingYard();
        const { subscriptionId } = await payForPro(yard.admin);

        const saved = await putEndpoint(yard.admin, 'http://127.0.0.1:9/hooks/baypulse');
        expect(saved.status).toBe(200);

        // Move the paid period into the past, as if 30 days went by.
        await prisma.$executeRaw`
            UPDATE subscriptions
               SET period_start = now() - interval '31 days',
                   period_end = now() - interval '1 second'
             WHERE id = ${subscriptionId}::uuid
        `;

        await expect(runSubscriptionExpiry({ subscriptionId })).resolves.toMatch(/^downgraded/);
        expect(await redis.get(entitlementsKey(yard.operatorId))).toBeNull();

        const blocked = await putEndpoint(yard.admin, 'http://127.0.0.1:9/hooks/other');
        expect(blocked.status).toBe(402);
        expect(blocked.body.error.code).toBe('PRO_PLAN_REQUIRED');

        const view = await getSubscription(yard.admin);
        expect(view.body.data).toMatchObject({
            plan: 'FREE',
            status: 'EXPIRED',
            currentPeriod: null,
            limits: { requestsPerMinute: 60, facilities: 1, activeDoorsPerFacility: 4 },
            features: { outboundWebhooks: false, monthlyStatements: false },
            webhookEndpoint: { url: 'http://127.0.0.1:9/hooks/baypulse', hasSecret: true },
        });
        expect(await prisma.facility.count({ where: { organizationId: yard.operatorId } })).toBe(1);
        expect(
            await prisma.dockDoor.count({
                where: { facility: { organizationId: yard.operatorId } },
            }),
        ).toBe(2);

        const source = subscriptionNoticeEmailSource('EXPIRED', subscriptionId);
        const email = await getQueue('emails').getJob(emailJobId(source, yard.admin.userId));
        expect(email?.data.data.notice).toBe('EXPIRED');
        expect(await runRenewalReminder({ subscriptionId })).toMatch(/^skipped/);
    });
});
