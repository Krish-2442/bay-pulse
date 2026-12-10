import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { UserRole } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { markNoShow } from '../../src/modules/appointments/yard.service.js';
import { balanceKey, listBalances } from '../../src/modules/ledger/ledger.service.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    createBookingYard,
    dryDoor,
    postCancel,
    type BookingYard,
    type Member,
} from '../helpers/booking-fixtures.js';
import { whileRedisDown } from '../helpers/redis-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await closeRedis();
});

/** A confirmed 30-minute booking that starts `startsInSeconds` from the database clock. */
const seedConfirmed = async (yard: BookingYard, startsInSeconds: number): Promise<string> => {
    const id = newId();

    await prisma.$executeRaw`
        INSERT INTO appointments
            (id, dock_door_id, carrier_org_id, starts_at, ends_at, pallet_count, load_reference)
        VALUES (${id}::uuid, ${dryDoor(yard, 0)}::uuid, ${yard.carrierId}::uuid,
                now() + ${startsInSeconds}::int * interval '1 second',
                now() + (${startsInSeconds}::int + 1800) * interval '1 second',
                10, 'PO-LEDGER')
    `;

    return id;
};

/** A booking whose slot started `minutesAgo` minutes ago, written off with its ₹1,500 fee. */
const postNoShowFee = async (yard: BookingYard, minutesAgo: number): Promise<string> => {
    const id = await seedConfirmed(yard, -minutesAgo * 60);
    await markNoShow(id);
    return id;
};

const getBalances = (member: Member) => {
    return request(app).get('/api/v1/balances').set('Authorization', member.bearer);
};

const getLedger = (member: Member, query: Record<string, string | number>) => {
    return request(app).get('/api/v1/ledger').query(query).set('Authorization', member.bearer);
};

describe('GET /balances', () => {
    it('caches a pair on first read, serves the cache next, and drops it after a journal', async () => {
        const yard = await createBookingYard();
        const key = balanceKey(yard.operatorId, yard.carrierId);
        await postNoShowFee(yard, 20);

        const miss = await getBalances(yard.admin);

        expect(miss.status).toBe(200);
        expect(miss.body.data.items).toEqual([
            {
                operatorOrgId: yard.operatorId,
                operatorName: expect.any(String),
                carrierOrgId: yard.carrierId,
                carrierName: expect.any(String),
                balancePaise: 150_000,
            },
        ]);
        expect(await redis.get(key)).toBe('150000');

        const ttl = await redis.ttl(key);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(300);

        // A planted value proves the second read never touched PostgreSQL.
        await redis.set(key, '123', 'KEEPTTL');
        const hit = await getBalances(yard.admin);
        expect(hit.body.data.items[0].balancePaise).toBe(123);

        await postNoShowFee(yard, 50);

        expect(await redis.exists(key)).toBe(0);
        const refreshed = await getBalances(yard.admin);
        expect(refreshed.body.data.items[0].balancePaise).toBe(300_000);
    });

    it('shows a dispatcher one row per operator they owe', async () => {
        const yard = await createBookingYard();
        await postNoShowFee(yard, 20);

        const response = await getBalances(yard.dispatcher);

        expect(response.body.data.items).toEqual([
            expect.objectContaining({ operatorOrgId: yard.operatorId, balancePaise: 150_000 }),
        ]);
    });

    it('drops the cached balance after a carrier late-cancel fee commits', async () => {
        const yard = await createBookingYard();
        const key = balanceKey(yard.operatorId, yard.carrierId);

        // One hour out: inside the 240-minute late-cancel window, long before grace ends.
        const id = await seedConfirmed(yard, 3_600);
        await redis.set(key, '1', 'EX', 300);

        const cancelled = await postCancel(app, yard.dispatcher, id);

        expect(cancelled.status).toBe(200);
        expect(await redis.exists(key)).toBe(0);
        expect((await getBalances(yard.admin)).body.data.items[0].balancePaise).toBe(75_000);
    });

    it('sums in PostgreSQL alone while Redis is unreachable', async () => {
        const yard = await createBookingYard();
        await postNoShowFee(yard, 20);
        const auth = {
            userId: yard.admin.userId,
            role: UserRole.OPERATOR_ADMIN,
            orgId: yard.operatorId,
        };

        const balances = await whileRedisDown(() => listBalances(auth));

        expect(balances.items[0]?.balancePaise).toBe(150_000);
    });
});

describe('GET /ledger', () => {
    it('pages lines newest first with a keyset cursor', async () => {
        const yard = await createBookingYard();
        await postNoShowFee(yard, 80);
        await postNoShowFee(yard, 20);

        const first = await getLedger(yard.admin, { carrierOrgId: yard.carrierId, limit: 3 });
        const second = await getLedger(yard.admin, {
            carrierOrgId: yard.carrierId,
            limit: 3,
            cursor: first.body.data.nextCursor,
        });

        const ids = [...first.body.data.items, ...second.body.data.items].map(
            (line: { id: string }) => line.id,
        );

        expect(first.status).toBe(200);
        expect(first.body.data.items).toHaveLength(3);
        expect(second.body.data.items).toHaveLength(1);
        expect(second.body.data.nextCursor).toBeNull();
        expect(new Set(ids).size).toBe(4);
        expect([...ids].sort().reverse()).toEqual(ids);
        expect(first.body.data.items[0]).toMatchObject({
            eventType: 'NO_SHOW',
            loadReference: 'PO-LEDGER',
            amountPaise: 150_000,
        });
    });

    it('scopes every read to the caller and their counterparties', async () => {
        const yard = await createBookingYard();
        const otherYard = await createBookingYard();
        await postNoShowFee(yard, 20);

        const withoutCarrier = await getLedger(yard.admin, {});
        const otherOperator = await getLedger(otherYard.admin, { carrierOrgId: yard.carrierId });
        const otherCarrier = await getLedger(otherYard.dispatcher, {
            carrierOrgId: yard.carrierId,
        });
        const ownCarrier = await getLedger(yard.dispatcher, {});
        const clerk = await getLedger(yard.clerk, { carrierOrgId: yard.carrierId });

        expect(withoutCarrier.status).toBe(400);
        expect(withoutCarrier.body.error.details.issues[0].path).toBe('carrierOrgId');
        expect(otherOperator.body.data.items).toEqual([]);
        expect(otherCarrier.status).toBe(404);
        expect(ownCarrier.body.data.items).toHaveLength(2);
        expect(clerk.status).toBe(403);
    });
});
