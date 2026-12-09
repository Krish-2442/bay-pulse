import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { createLogger } from '../../src/shared/logger.js';
import { callerFor, createOrganization, grantPro, type Caller } from '../helpers/redis-fixtures.js';

interface Operator {
    orgId: string;
    admin: Caller;
    clerk: Caller;
}

const ON = { isActive: true };
const OFF = { isActive: false };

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

const facilityBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
    return {
        name: 'Bhiwandi DC-1',
        timezone: 'Asia/Kolkata',
        opensAt: '06:00',
        closesAt: '22:00',
        slotMinutes: 30,
        maxSlotsPerBooking: 4,
        graceMinutes: 15,
        freeMinutes: 120,
        lateCancelWindowMinutes: 240,
        maxDailyAppointments: 200,
        detentionBlockPaise: 50_000,
        lumperPalletPaise: 2_500,
        noShowFeePaise: 150_000,
        lateCancelFeePaise: 75_000,
        ...overrides,
    };
};

const createOperator = async (plan: 'FREE' | 'PRO' = 'FREE'): Promise<Operator> => {
    const orgId = await createOrganization('OPERATOR');

    if (plan === 'PRO') {
        await grantPro(orgId);
    }

    return {
        orgId,
        admin: await callerFor(orgId, 'OPERATOR_ADMIN'),
        clerk: await callerFor(orgId, 'GATE_CLERK'),
    };
};

const postFacility = (caller: Caller, overrides: Record<string, unknown> = {}) => {
    return request(app)
        .post('/api/v1/facilities')
        .set('Authorization', caller.bearer)
        .send(facilityBody(overrides));
};

const postDoor = (caller: Caller, facilityId: string, code: string, doorType = 'DRY') => {
    return request(app)
        .post(`/api/v1/facilities/${facilityId}/doors`)
        .set('Authorization', caller.bearer)
        .send({ code, doorType });
};

const patchDoor = (caller: Caller, facilityId: string, doorId: string, body: object) => {
    return request(app)
        .patch(`/api/v1/facilities/${facilityId}/doors/${doorId}`)
        .set('Authorization', caller.bearer)
        .send(body);
};

describe('facilities', () => {
    it('creates a facility with a server booking code and lists it for staff only', async () => {
        const operator = await createOperator();
        const carrierOrgId = await createOrganization('CARRIER');
        const dispatcher = await callerFor(carrierOrgId, 'CARRIER_DISPATCHER');

        const created = await postFacility(operator.admin);
        const asClerk = await request(app)
            .get('/api/v1/facilities')
            .set('Authorization', operator.clerk.bearer);
        const asCarrier = await request(app)
            .get('/api/v1/facilities')
            .set('Authorization', dispatcher.bearer);
        const clerkCreate = await postFacility(operator.clerk);

        expect(created.status).toBe(201);
        expect(created.body.data.bookingCode).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
        expect(created.body.data.opensAt).toBe('06:00');
        expect(created.body.data.createdAt).toMatch(/Z$/);
        expect(asClerk.status).toBe(200);
        expect(asClerk.body.data.items.map((item: { id: string }) => item.id)).toEqual([
            created.body.data.id,
        ]);
        expect(asCarrier.status).toBe(403);
        expect(clerkCreate.status).toBe(403);
    });

    it('caps a Free operator at one facility, even for two parallel creates', async () => {
        const free = await createOperator();
        const pro = await createOperator('PRO');

        const parallel = await Promise.all([postFacility(free.admin), postFacility(free.admin)]);
        const proFirst = await postFacility(pro.admin);
        const proSecond = await postFacility(pro.admin, { name: 'Bhiwandi DC-2' });

        const statuses = parallel.map((response) => response.status).sort();
        const refused = parallel.find((response) => response.status === 402);

        expect(statuses).toEqual([201, 402]);
        expect(refused?.body.error.code).toBe('PLAN_LIMIT_REACHED');
        expect(refused?.body.error.details).toEqual({ resource: 'facilities', limit: 1 });
        expect(await prisma.facility.count({ where: { organizationId: free.orgId } })).toBe(1);
        expect([proFirst.status, proSecond.status]).toEqual([201, 201]);
    });

    it('answers 422 when a partial update breaks the merged row', async () => {
        const operator = await createOperator();
        const created = await postFacility(operator.admin, { closesAt: '21:30' });
        const path = `/api/v1/facilities/${created.body.data.id}`;

        const badGrid = await request(app)
            .patch(path)
            .set('Authorization', operator.admin.bearer)
            .send({ slotMinutes: 60 });
        const badZone = await request(app)
            .patch(path)
            .set('Authorization', operator.admin.bearer)
            .send({ timezone: 'Mars/Base' });
        const renamed = await request(app)
            .patch(path)
            .set('Authorization', operator.admin.bearer)
            .send({ name: 'Bhiwandi DC-2', graceMinutes: 30 });

        expect(badGrid.status).toBe(422);
        expect(badGrid.body.error.code).toBe('VALIDATION_FAILED');
        expect(badGrid.body.error.details).toEqual({ constraint: 'facilities_slot_grid_check' });
        expect(badZone.status).toBe(400);
        expect(renamed.status).toBe(200);
        expect(renamed.body.data).toMatchObject({ name: 'Bhiwandi DC-2', graceMinutes: 30 });
    });

    it('hides other tenants behind 404; platform admins may read but never write', async () => {
        const owner = await createOperator();
        const stranger = await createOperator();
        const platformAdmin = await callerFor(null, 'PLATFORM_ADMIN');
        const created = await postFacility(owner.admin);
        const facilityId = created.body.data.id as string;

        const strangerPatch = await request(app)
            .patch(`/api/v1/facilities/${facilityId}`)
            .set('Authorization', stranger.admin.bearer)
            .send({ name: 'Taken Over' });
        const strangerDoors = await request(app)
            .get(`/api/v1/facilities/${facilityId}/doors`)
            .set('Authorization', stranger.clerk.bearer);
        const strangerNewDoor = await postDoor(stranger.admin, facilityId, 'X01');
        const adminDoors = await request(app)
            .get(`/api/v1/facilities/${facilityId}/doors`)
            .set('Authorization', platformAdmin.bearer);
        const adminPatch = await request(app)
            .patch(`/api/v1/facilities/${facilityId}`)
            .set('Authorization', platformAdmin.bearer)
            .send({ name: 'Taken Over' });

        expect(strangerPatch.status).toBe(404);
        expect(strangerDoors.status).toBe(404);
        expect(strangerNewDoor.status).toBe(404);
        expect(adminDoors.status).toBe(200);
        expect(adminPatch.status).toBe(403);
        expect(await prisma.dockDoor.count({ where: { facilityId } })).toBe(0);
    });
});

describe('dock doors', () => {
    it('keeps a Free facility at 4 active doors; deactivating one frees a place', async () => {
        const operator = await createOperator();
        const created = await postFacility(operator.admin);
        const facilityId = created.body.data.id as string;
        const doorIds: string[] = [];

        for (const code of ['D01', 'D02', 'D03', 'D04']) {
            const door = await postDoor(operator.admin, facilityId, code);
            expect(door.status).toBe(201);
            doorIds.push(door.body.data.id as string);
        }

        const secondDoorId = doorIds[1] ?? '';
        const fifth = await postDoor(operator.admin, facilityId, 'D05');
        const deactivated = await patchDoor(operator.admin, facilityId, secondDoorId, OFF);
        const fifthAgain = await postDoor(operator.admin, facilityId, 'D05');
        const reactivated = await patchDoor(operator.admin, facilityId, secondDoorId, ON);
        const listed = await request(app)
            .get(`/api/v1/facilities/${facilityId}/doors`)
            .set('Authorization', operator.clerk.bearer);

        expect(fifth.status).toBe(402);
        expect(fifth.body.error.details).toEqual({ resource: 'activeDoors', limit: 4 });
        expect(deactivated.body.data.isActive).toBe(false);
        expect(fifthAgain.status).toBe(201);
        expect(reactivated.status).toBe(402);
        expect(listed.body.data.items.map((door: { code: string }) => door.code)).toEqual([
            'D01',
            'D02',
            'D03',
            'D04',
            'D05',
        ]);
    });

    it('answers 409 INVALID_STATE for a duplicate code after normalisation', async () => {
        const operator = await createOperator();
        const created = await postFacility(operator.admin);
        const facilityId = created.body.data.id as string;

        const first = await postDoor(operator.admin, facilityId, 'D01');
        const second = await postDoor(operator.admin, facilityId, 'D02');
        const duplicate = await postDoor(operator.admin, facilityId, ' d01 ', 'REEFER');
        const rename = { code: 'D01' };
        const secondId = second.body.data.id as string;
        const renameClash = await patchDoor(operator.admin, facilityId, secondId, rename);

        expect(first.status).toBe(201);
        expect(duplicate.status).toBe(409);
        expect(duplicate.body.error.code).toBe('INVALID_STATE');
        expect(renameClash.status).toBe(409);
        expect(await prisma.dockDoor.count({ where: { facilityId } })).toBe(2);
    });
});

describe('facility lookup', () => {
    it('returns booking rules; unknown codes and suspended operators look alike', async () => {
        const operator = await createOperator();
        const carrierOrgId = await createOrganization('CARRIER');
        const dispatcher = await callerFor(carrierOrgId, 'CARRIER_DISPATCHER');
        const created = await postFacility(operator.admin);
        const code = created.body.data.bookingCode as string;

        const found = await request(app)
            .get('/api/v1/facilities/lookup')
            .query({ code: code.toLowerCase() })
            .set('Authorization', dispatcher.bearer);
        const unknown = await request(app)
            .get('/api/v1/facilities/lookup')
            .query({ code: 'ZZZZ-ZZZZ' })
            .set('Authorization', dispatcher.bearer);
        const asOperator = await request(app)
            .get('/api/v1/facilities/lookup')
            .query({ code })
            .set('Authorization', operator.admin.bearer);

        await prisma.organization.update({
            where: { id: operator.orgId },
            data: { status: 'SUSPENDED' },
        });
        const suspended = await request(app)
            .get('/api/v1/facilities/lookup')
            .query({ code })
            .set('Authorization', dispatcher.bearer);

        expect(found.status).toBe(200);
        expect(found.body.data).toMatchObject({
            id: created.body.data.id,
            operatorOrgId: operator.orgId,
            opensAt: '06:00',
            bookingHorizonDays: 7,
        });
        expect(unknown.status).toBe(404);
        expect(asOperator.status).toBe(403);
        expect(suspended.status).toBe(404);
        expect(suspended.body.error.code).toBe(unknown.body.error.code);
        expect(suspended.body.error.message).toBe(unknown.body.error.message);
    });
});
