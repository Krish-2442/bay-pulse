import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { invalidateEntitlements } from '../../src/modules/billing/entitlements.service.js';
import {
    availabilityKey,
    getAvailability,
    invalidateAvailability,
} from '../../src/modules/facilities/availability.service.js';
import { addCalendarDays, localDateOf } from '../../src/shared/facility-time.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import { bookAppointment, createYard, facilityData, type Yard } from '../helpers/db-fixtures.js';
import { callerFor, grantPro, whileRedisDown, type Caller } from '../helpers/redis-fixtures.js';

interface SlotView {
    startsAt: string;
    localTime: string;
    freeDoors: number;
}

const IST = 'Asia/Kolkata';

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

// Dates are facility-local, like the API: "today" in Bhiwandi, not on the test machine.
const localDay = (daysAhead: number): string => {
    return addCalendarDays(localDateOf(new Date(), IST), daysAhead);
};

const atLocal = (date: string, clockTime: string): Date => {
    return new Date(`${date}T${clockTime}:00+05:30`);
};

const getGrid = (caller: Caller, facilityId: string, date: string, doorType = 'DRY') => {
    return request(app)
        .get(`/api/v1/facilities/${facilityId}/availability`)
        .query({ date, doorType })
        .set('Authorization', caller.bearer);
};

const freeDoorsAt = (slots: SlotView[], localTime: string): number | undefined => {
    return slots.find((slot) => slot.localTime === localTime)?.freeDoors;
};

// SCAN, like the production invalidation: KEYS is never used, even in tests.
const cachedGridKeys = async (facilityId: string): Promise<string[]> => {
    const keys: string[] = [];

    for await (const batch of redis.scanStream({ match: `avail:${facilityId}:*`, count: 100 })) {
        keys.push(...(batch as string[]));
    }

    return keys;
};

const addDryDoors = async (yard: Yard, codes: string[]): Promise<void> => {
    for (const code of codes) {
        await prisma.dockDoor.create({
            data: { facilityId: yard.facilityId, code, doorType: 'DRY' },
        });
    }
};

describe('availability grid', () => {
    it('counts doors held by active bookings only, then serves the cached grid', async () => {
        const yard = await createYard();
        const carrier = await callerFor(yard.carrierId, 'CARRIER_DISPATCHER');
        const date = localDay(1);
        const [doorOne, doorTwo] = yard.doorIds;

        await bookAppointment(yard, {
            dockDoorId: doorOne,
            startsAt: atLocal(date, '09:00'),
            minutes: 60,
        });
        await bookAppointment(yard, {
            dockDoorId: doorTwo,
            startsAt: atLocal(date, '09:00'),
            status: 'CANCELLED',
        });
        // Ends exactly at 09:00: half-open ranges mean it does not block the 09:00 slot.
        await bookAppointment(yard, {
            dockDoorId: doorTwo,
            startsAt: atLocal(date, '08:00'),
            minutes: 60,
        });

        const first = await getGrid(carrier, yard.facilityId, date);
        const key = availabilityKey(yard.facilityId, date, 'DRY');
        const ttl = await redis.ttl(key);
        const cached = JSON.parse((await redis.get(key)) ?? 'null');

        await bookAppointment(yard, { dockDoorId: doorTwo, startsAt: atLocal(date, '10:00') });
        const second = await getGrid(carrier, yard.facilityId, date);

        const slots = first.body.data.slots as SlotView[];
        expect(first.status).toBe(200);
        expect(slots).toHaveLength(32);
        expect(slots[0]).toEqual({
            startsAt: atLocal(date, '06:00').toISOString(),
            localTime: '06:00',
            freeDoors: 2,
        });
        expect(freeDoorsAt(slots, '08:30')).toBe(1);
        expect(freeDoorsAt(slots, '09:00')).toBe(1);
        expect(freeDoorsAt(slots, '09:30')).toBe(1);
        expect(freeDoorsAt(slots, '10:00')).toBe(2);
        expect(JSON.stringify(first.body)).not.toContain(yard.carrierId);
        expect(ttl).toBeGreaterThan(55);
        expect(ttl).toBeLessThanOrEqual(60);
        expect(cached).toEqual(first.body.data);
        // The 10:00 booking skipped invalidation on purpose: an unchanged count proves a cache hit.
        expect(freeDoorsAt(second.body.data.slots as SlotView[], '10:00')).toBe(2);
    });

    it('rebuilds a corrupted cache entry from PostgreSQL', async () => {
        const yard = await createYard();
        const carrier = await callerFor(yard.carrierId, 'CARRIER_DISPATCHER');
        const date = localDay(1);
        const key = availabilityKey(yard.facilityId, date, 'DRY');
        await redis.set(key, '{"slots":"not-a-list"}', 'EX', 60);

        const response = await getGrid(carrier, yard.facilityId, date);
        const rewritten = JSON.parse((await redis.get(key)) ?? 'null');

        expect(response.status).toBe(200);
        expect(response.body.data.slots).toHaveLength(32);
        expect(rewritten).toEqual(response.body.data);
    });

    it('drops every grid of the facility after a door change commits, and no other', async () => {
        const yard = await createYard();
        const admin = await callerFor(yard.operatorId, 'OPERATOR_ADMIN');
        const date = localDay(1);
        const otherFacilityKey = availabilityKey(newId(), date, 'DRY');

        await getGrid(admin, yard.facilityId, date, 'DRY');
        await getGrid(admin, yard.facilityId, date, 'REEFER');
        await redis.set(otherFacilityKey, '{}', 'EX', 60);
        const cachedBefore = await redis.exists(
            availabilityKey(yard.facilityId, date, 'DRY'),
            availabilityKey(yard.facilityId, date, 'REEFER'),
        );

        const deactivated = await request(app)
            .patch(`/api/v1/facilities/${yard.facilityId}/doors/${yard.doorIds[1]}`)
            .set('Authorization', admin.bearer)
            .send({ isActive: false });
        const remaining = await cachedGridKeys(yard.facilityId);
        const refreshed = await getGrid(admin, yard.facilityId, date, 'DRY');

        expect(cachedBefore).toBe(2);
        expect(deactivated.status).toBe(200);
        expect(remaining).toEqual([]);
        expect(await redis.exists(otherFacilityKey)).toBe(1);
        expect(freeDoorsAt(refreshed.body.data.slots as SlotView[], '06:00')).toBe(1);
    });

    it('books only the first 4 active doors of the oldest facility on the Free plan', async () => {
        const yard = await createYard();
        const carrier = await callerFor(yard.carrierId, 'CARRIER_DISPATCHER');
        const date = localDay(1);
        await addDryDoors(yard, ['D03', 'D04', 'D05', 'D06']);
        const newer = await prisma.facility.create({ data: facilityData(yard.operatorId) });
        await prisma.dockDoor.create({
            data: { facilityId: newer.id, code: 'N01', doorType: 'DRY' },
        });

        const free = await getGrid(carrier, yard.facilityId, date);
        const freeNewer = await getGrid(carrier, newer.id, date);

        await grantPro(yard.operatorId);
        await invalidateEntitlements(yard.operatorId);
        await invalidateAvailability(yard.facilityId);
        const pro = await getGrid(carrier, yard.facilityId, date);

        expect(freeDoorsAt(free.body.data.slots as SlotView[], '06:00')).toBe(4);
        expect(freeDoorsAt(freeNewer.body.data.slots as SlotView[], '06:00')).toBe(0);
        expect(freeDoorsAt(pro.body.data.slots as SlotView[], '06:00')).toBe(6);
    });

    it('rejects dates outside the operator horizon: 7 days on Free, 30 on Pro', async () => {
        const freeYard = await createYard();
        const proYard = await createYard();
        await grantPro(proYard.operatorId);
        const freeCarrier = await callerFor(freeYard.carrierId, 'CARRIER_DISPATCHER');
        const proCarrier = await callerFor(proYard.carrierId, 'CARRIER_DISPATCHER');

        const lastFree = await getGrid(freeCarrier, freeYard.facilityId, localDay(6));
        const pastFree = await getGrid(freeCarrier, freeYard.facilityId, localDay(7));
        const yesterday = await getGrid(freeCarrier, freeYard.facilityId, localDay(-1));
        const lastPro = await getGrid(proCarrier, proYard.facilityId, localDay(29));
        const pastPro = await getGrid(proCarrier, proYard.facilityId, localDay(30));

        expect(lastFree.status).toBe(200);
        expect(pastFree.status).toBe(422);
        expect(pastFree.body.error.code).toBe('OUTSIDE_BOOKING_HORIZON');
        expect(pastFree.body.error.details).toEqual({
            today: localDay(0),
            lastBookableDate: localDay(6),
        });
        expect(yesterday.status).toBe(422);
        expect(lastPro.status).toBe(200);
        expect(pastPro.status).toBe(422);
    });
});

describe('availability resilience and limits', () => {
    it('reads PostgreSQL while Redis is down, but the HTTP route fails closed with 503', async () => {
        const yard = await createYard();
        const carrier = await callerFor(yard.carrierId, 'CARRIER_DISPATCHER');
        const date = localDay(1);
        const query = { date, doorType: 'DRY' as const };
        await bookAppointment(yard, {
            dockDoorId: yard.doorIds[0],
            startsAt: atLocal(date, '09:00'),
        });

        const outage = await whileRedisDown(async () => {
            const grid = await getAvailability(carrier.claims, yard.facilityId, query);
            const http = await getGrid(carrier, yard.facilityId, date);
            return { grid, status: http.status };
        });

        expect(freeDoorsAt(outage.grid.slots, '09:00')).toBe(1);
        expect(freeDoorsAt(outage.grid.slots, '09:30')).toBe(2);
        expect(outage.status).toBe(503);
        // Nothing was cached during the outage, so no grid can outlive it.
        expect(await redis.exists(availabilityKey(yard.facilityId, date, 'DRY'))).toBe(0);
    });

    it('gives carriers a pair budget sized by the operator plan; staff use the org one', async () => {
        const yard = await createYard();
        const carrier = await callerFor(yard.carrierId, 'CARRIER_DISPATCHER');
        const clerk = await callerFor(yard.operatorId, 'GATE_CLERK');
        const date = localDay(1);
        const pairKey = `rl:${yard.carrierId}:${yard.operatorId}`;

        const first = await getGrid(carrier, yard.facilityId, date);
        const asClerk = await getGrid(clerk, yard.facilityId, date);
        const pairCount = await redis.zcard(pairKey);
        const carrierOrgCount = await redis.exists(`rl:${yard.carrierId}`);

        const burst = await Promise.all(
            Array.from({ length: 59 }, () => getGrid(carrier, yard.facilityId, date)),
        );
        const overLimit = await getGrid(carrier, yard.facilityId, date);
        const unknownFacility = await getGrid(carrier, newId(), date);
        const malformedId = await getGrid(carrier, 'not-a-uuid', date);

        expect(first.headers['ratelimit-limit']).toBe('60');
        expect(pairCount).toBe(1);
        expect(carrierOrgCount).toBe(0);
        expect(asClerk.status).toBe(200);
        expect(await redis.zcard(`rl:${yard.operatorId}`)).toBe(1);
        expect(burst.every((response) => response.status === 200)).toBe(true);
        expect(overLimit.status).toBe(429);
        expect(Number(overLimit.headers['retry-after'])).toBeGreaterThan(0);
        expect(unknownFacility.status).toBe(404);
        expect(malformedId.status).toBe(404);
    });

    it("hides another operator's grid from its staff behind 404", async () => {
        const yard = await createYard();
        const strangerYard = await createYard();
        const strangerClerk = await callerFor(strangerYard.operatorId, 'GATE_CLERK');

        const response = await getGrid(strangerClerk, yard.facilityId, localDay(1));

        expect(response.status).toBe(404);
    });
});
