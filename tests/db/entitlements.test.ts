import express, { type Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { errorHandler } from '../../src/http/error-handler.js';
import { requestId } from '../../src/http/request-id.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { requireFeature } from '../../src/modules/billing/entitlements.middleware.js';
import {
    entitlementsKey,
    getEntitlements,
    invalidateEntitlements,
} from '../../src/modules/billing/entitlements.service.js';
import { requireAuth } from '../../src/modules/identity/auth.middleware.js';
import { readOrgStatus } from '../../src/modules/identity/orgs.service.js';
import { newId } from '../../src/shared/ids.js';
import {
    callerFor,
    createOrganization,
    grantPro,
    whileRedisDown,
} from '../helpers/redis-fixtures.js';

const FREE_OPERATOR = {
    type: 'OPERATOR',
    status: 'ACTIVE',
    plan: 'FREE',
    limits: { requestsPerMinute: 60, bookingHorizonDays: 7 },
};

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await closeRedis();
});

const cachedEntry = async (orgId: string): Promise<unknown> => {
    const raw = await redis.get(entitlementsKey(orgId));
    return raw === null ? null : JSON.parse(raw);
};

const insertSubscription = async (orgId: string, from: string, to: string): Promise<void> => {
    await prisma.$executeRaw`
        INSERT INTO subscriptions (id, organization_id, plan, period_start, period_end)
        VALUES (${newId()}::uuid, ${orgId}::uuid, 'PRO',
                now() + ${from}::interval, now() + ${to}::interval)
    `;
};

describe('getEntitlements (cache-aside on ent:{orgId})', () => {
    it('loads PostgreSQL on a miss and caches the full document for 300 s', async () => {
        const orgId = await createOrganization('OPERATOR');

        const loaded = await getEntitlements(orgId);
        const ttl = await redis.ttl(entitlementsKey(orgId));

        expect(loaded).toEqual(FREE_OPERATOR);
        expect(await cachedEntry(orgId)).toEqual(FREE_OPERATOR);
        expect(ttl).toBeGreaterThan(295);
        expect(ttl).toBeLessThanOrEqual(300);
        expect(await getEntitlements(newId())).toBeNull();
    });

    it('serves a hit from Redis, even when PostgreSQL has since changed', async () => {
        const orgId = await createOrganization('OPERATOR');
        const proLimits = { requestsPerMinute: 600, bookingHorizonDays: 30 };
        const proEntry = { ...FREE_OPERATOR, plan: 'PRO', limits: proLimits };
        await redis.set(entitlementsKey(orgId), JSON.stringify(proEntry), 'EX', 300);

        expect(await getEntitlements(orgId)).toEqual(proEntry);
    });

    it('gives a current Pro period 600/min and never caches past its end', async () => {
        const orgId = await createOrganization('OPERATOR');
        await grantPro(orgId, 90);

        const loaded = await getEntitlements(orgId);
        const ttl = await redis.ttl(entitlementsKey(orgId));

        expect(loaded?.plan).toBe('PRO');
        expect(loaded?.limits).toEqual({ requestsPerMinute: 600, bookingHorizonDays: 30 });
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(90);
    });

    it('treats an expired period and a not-yet-started period as Free', async () => {
        const orgId = await createOrganization('OPERATOR');
        await insertSubscription(orgId, '-40 days', '-10 days');
        await insertSubscription(orgId, '1 day', '31 days');

        expect((await getEntitlements(orgId))?.plan).toBe('FREE');
    });

    it('rebuilds a corrupted or outdated entry from PostgreSQL', async () => {
        const corrupted = await createOrganization('OPERATOR');
        const outdated = await createOrganization('OPERATOR');
        await redis.set(entitlementsKey(corrupted), '{not json', 'EX', 300);
        await redis.set(entitlementsKey(outdated), JSON.stringify({ status: 'ACTIVE' }), 'EX', 300);

        expect(await getEntitlements(corrupted)).toEqual(FREE_OPERATOR);
        expect(await getEntitlements(outdated)).toEqual(FREE_OPERATOR);
        expect(await cachedEntry(corrupted)).toEqual(FREE_OPERATOR);
        expect(await cachedEntry(outdated)).toEqual(FREE_OPERATOR);
    });

    it('shows a committed status change only after invalidation', async () => {
        const orgId = await createOrganization('CARRIER');
        await getEntitlements(orgId);
        await prisma.organization.update({ where: { id: orgId }, data: { status: 'SUSPENDED' } });

        const beforeInvalidation = await readOrgStatus(orgId);
        await invalidateEntitlements(orgId);
        const afterInvalidation = await readOrgStatus(orgId);

        expect(beforeInvalidation).toBe('ACTIVE');
        expect(afterInvalidation).toBe('SUSPENDED');
    });

    it('answers from PostgreSQL while Redis is down and writes nothing', async () => {
        const orgId = await createOrganization('OPERATOR');
        await grantPro(orgId);

        const whileDown = await whileRedisDown(async () => {
            const entitlements = await getEntitlements(orgId);
            const status = await readOrgStatus(orgId);
            return { entitlements, status };
        });

        expect(whileDown.entitlements?.plan).toBe('PRO');
        expect(whileDown.status).toBe('ACTIVE');
        expect(await redis.exists(entitlementsKey(orgId))).toBe(0);
    });
});

describe('requireFeature', () => {
    const buildApp = (): Express => {
        const app = express();

        app.use(requestId);
        app.put('/webhook-endpoint', requireAuth, requireFeature('outboundWebhooks'), (_, res) => {
            res.sendStatus(204);
        });
        app.use(errorHandler);

        return app;
    };

    it('answers 402 PRO_PLAN_REQUIRED on Free and lets a Pro operator through', async () => {
        const app = buildApp();
        const freeOrg = await createOrganization('OPERATOR');
        const proOrg = await createOrganization('OPERATOR');
        await grantPro(proOrg);
        const freeAdmin = await callerFor(freeOrg, 'OPERATOR_ADMIN');
        const proAdmin = await callerFor(proOrg, 'OPERATOR_ADMIN');

        const onFree = await request(app)
            .put('/webhook-endpoint')
            .set('Authorization', freeAdmin.bearer);
        const onPro = await request(app)
            .put('/webhook-endpoint')
            .set('Authorization', proAdmin.bearer);

        expect(onFree.status).toBe(402);
        expect(onFree.body.error.code).toBe('PRO_PLAN_REQUIRED');
        expect(onPro.status).toBe(204);
    });
});
