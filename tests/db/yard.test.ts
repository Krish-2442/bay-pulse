import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import type { AppointmentStatus } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { markNoShow } from '../../src/modules/appointments/yard.service.js';
import { localDateOf } from '../../src/shared/facility-time.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    createBookingYard,
    dryDoor,
    type BookingYard,
    type Member,
} from '../helpers/booking-fixtures.js';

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

interface SeedOptions {
    startsInSeconds: number;
    status?: AppointmentStatus;
    palletCount?: number;
    checkedInSecondsAgo?: number;
}

type YardStep = 'check-in' | 'at-door' | 'complete';

/**
 * Inserts a 30-minute booking timed against the database clock (the clock every guard reads),
 * optionally with its CHECKED_IN event, for states the API would need real waiting to reach.
 */
const seedBooking = async (
    yard: BookingYard,
    doorId: string,
    options: SeedOptions,
): Promise<string> => {
    const id = newId();
    const status = options.status ?? 'CONFIRMED';
    const palletCount = options.palletCount ?? 12;

    await prisma.$executeRaw`
        INSERT INTO appointments
            (id, dock_door_id, carrier_org_id, starts_at, ends_at, pallet_count, load_reference, status)
        VALUES (${id}::uuid, ${doorId}::uuid, ${yard.carrierId}::uuid,
                now() + ${options.startsInSeconds}::int * interval '1 second',
                now() + (${options.startsInSeconds}::int + 1800) * interval '1 second',
                ${palletCount}::smallint, 'PO-YARD', ${status}::appointment_status)
    `;

    if (options.checkedInSecondsAgo !== undefined) {
        await prisma.$executeRaw`
            INSERT INTO appointment_events (id, appointment_id, event_type, actor_user_id, occurred_at)
            VALUES (${newId()}::uuid, ${id}::uuid, 'CHECKED_IN', ${yard.clerk.userId}::uuid,
                    now() - ${options.checkedInSecondsAgo}::int * interval '1 second')
        `;
    }

    return id;
};

const postStep = (member: Member, appointmentId: string, step: YardStep) => {
    return request(app)
        .post(`/api/v1/appointments/${appointmentId}/${step}`)
        .set('Authorization', member.bearer);
};

const eventTypesOf = async (appointmentId: string): Promise<string[]> => {
    const events = await prisma.appointmentEvent.findMany({
        where: { appointmentId },
        orderBy: { id: 'asc' },
    });

    return events.map((event) => event.eventType);
};

const ledgerLinesOf = (appointmentId: string) => {
    return prisma.ledgerEntry.findMany({
        where: { event: { appointmentId } },
        orderBy: { id: 'asc' },
        select: { account: true, direction: true, amountPaise: true },
    });
};

const statusOf = async (appointmentId: string): Promise<string> => {
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
    return row.status;
};

describe('yard flow', () => {
    it('checks in, docks, corrects pallets and departs with a lumper-only journal', async () => {
        const yard = await createBookingYard();
        const id = await seedBooking(yard, dryDoor(yard, 0), { startsInSeconds: 600 });

        const checkedIn = await postStep(yard.clerk, id, 'check-in');
        expect(checkedIn.status).toBe(200);
        expect(checkedIn.body.data.status).toBe('CHECKED_IN');

        const docked = await postStep(yard.clerk, id, 'at-door');
        expect(docked.body.data.status).toBe('AT_DOOR');

        const pallets = await request(app)
            .patch(`/api/v1/appointments/${id}/pallets`)
            .set('Authorization', yard.clerk.bearer)
            .send({ palletCount: 20 });
        expect(pallets.body.data.palletCount).toBe(20);

        // Departing before the slot even starts: the detention clock never ran.
        const departed = await postStep(yard.clerk, id, 'complete');
        expect(departed.status).toBe(200);
        expect(departed.body.data).toMatchObject({
            appointment: { id, status: 'COMPLETED', palletCount: 20 },
            dwellMinutes: 0,
            detentionBlocks: 0,
            detentionPaise: 0,
            lumperPaise: 50_000,
        });

        expect(await eventTypesOf(id)).toEqual([
            'CHECKED_IN',
            'AT_DOOR',
            'PALLETS_UPDATED',
            'COMPLETED',
        ]);
        expect(await ledgerLinesOf(id)).toEqual([
            { account: 'CARRIER_RECEIVABLE', direction: 'DEBIT', amountPaise: 50_000 },
            { account: 'LUMPER_REVENUE', direction: 'CREDIT', amountPaise: 50_000 },
        ]);
    });

    it('nets detention against lumper in one journal, turning the balance into carrier credit', async () => {
        const yard = await createBookingYard();

        // Slot started 170 minutes ago, check-in 165.5 minutes ago: dwell 165, so 45 minutes over
        // free time = 3 blocks. The half minute keeps the floor stable against clock jitter.
        const id = await seedBooking(yard, dryDoor(yard, 0), {
            startsInSeconds: -10_200,
            status: 'AT_DOOR',
            palletCount: 20,
            checkedInSecondsAgo: 9_930,
        });

        const departed = await postStep(yard.admin, id, 'complete');

        expect(departed.body.data).toMatchObject({
            dwellMinutes: 165,
            detentionBlocks: 3,
            detentionPaise: 150_000,
            lumperPaise: 50_000,
        });
        expect(await ledgerLinesOf(id)).toEqual([
            { account: 'CARRIER_RECEIVABLE', direction: 'DEBIT', amountPaise: 50_000 },
            { account: 'LUMPER_REVENUE', direction: 'CREDIT', amountPaise: 50_000 },
            { account: 'DETENTION_EXPENSE', direction: 'DEBIT', amountPaise: 150_000 },
            { account: 'CARRIER_RECEIVABLE', direction: 'CREDIT', amountPaise: 150_000 },
        ]);

        const balances = await request(app)
            .get('/api/v1/balances')
            .set('Authorization', yard.admin.bearer);
        expect(balances.body.data.items).toEqual([
            expect.objectContaining({ carrierOrgId: yard.carrierId, balancePaise: -100_000 }),
        ]);
    });

    it('refuses a check-in after the grace period with 409 GRACE_PERIOD_ENDED', async () => {
        const yard = await createBookingYard();
        const id = await seedBooking(yard, dryDoor(yard, 0), { startsInSeconds: -16 * 60 });

        const response = await postStep(yard.clerk, id, 'check-in');

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('GRACE_PERIOD_ENDED');
        expect(await statusOf(id)).toBe('CONFIRMED');
    });

    it('answers 409 DOOR_OCCUPIED while an overstaying truck still holds the door', async () => {
        const yard = await createBookingYard();
        const door = dryDoor(yard, 0);

        // Non-overlapping slots, so only one_truck_at_each_door can object.
        await seedBooking(yard, door, { startsInSeconds: -2_400, status: 'AT_DOOR' });
        const next = await seedBooking(yard, door, {
            startsInSeconds: 1_200,
            status: 'CHECKED_IN',
        });

        const response = await postStep(yard.clerk, next, 'at-door');

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('DOOR_OCCUPIED');
        expect(await statusOf(next)).toBe('CHECKED_IN');
        expect(await eventTypesOf(next)).toEqual([]);
    });

    it('rejects steps out of order with 409 INVALID_STATE and the current status', async () => {
        const yard = await createBookingYard();
        const confirmed = await seedBooking(yard, dryDoor(yard, 0), { startsInSeconds: 600 });
        const inYard = await seedBooking(yard, dryDoor(yard, 1), {
            startsInSeconds: 600,
            status: 'CHECKED_IN',
        });

        const docked = await postStep(yard.clerk, confirmed, 'at-door');
        const departed = await postStep(yard.clerk, inYard, 'complete');

        expect(docked.status).toBe(409);
        expect(docked.body.error).toMatchObject({
            code: 'INVALID_STATE',
            details: { status: 'CONFIRMED' },
        });
        expect(departed.body.error).toMatchObject({
            code: 'INVALID_STATE',
            details: { status: 'CHECKED_IN' },
        });
    });

    it('moves a checked-in truck to a free door and guards the booked and foreign ones', async () => {
        const yard = await createBookingYard({ dryDoors: 3 });
        const truck = await seedBooking(yard, dryDoor(yard, 0), {
            startsInSeconds: 1_200,
            status: 'CHECKED_IN',
        });
        await seedBooking(yard, dryDoor(yard, 1), { startsInSeconds: 1_200 });
        const otherYard = await createBookingYard();

        const move = (dockDoorId: string) => {
            return request(app)
                .post(`/api/v1/appointments/${truck}/move`)
                .set('Authorization', yard.clerk.bearer)
                .send({ dockDoorId });
        };

        const booked = await move(dryDoor(yard, 1));
        const foreign = await move(dryDoor(otherYard, 0));
        const free = await move(dryDoor(yard, 2));

        expect(booked.status).toBe(409);
        expect(booked.body.error.code).toBe('SLOT_UNAVAILABLE');
        expect(foreign.status).toBe(404);
        expect(free.status).toBe(200);
        expect(free.body.data.dockDoorId).toBe(dryDoor(yard, 2));
        expect(await eventTypesOf(truck)).toEqual(['DOOR_CHANGED']);
    });

    it('keeps yard steps to the staff of the facility operator', async () => {
        const yard = await createBookingYard();
        const otherYard = await createBookingYard();
        const id = await seedBooking(yard, dryDoor(yard, 0), { startsInSeconds: 600 });

        const byCarrier = await postStep(yard.dispatcher, id, 'check-in');
        const byOtherOperator = await postStep(otherYard.clerk, id, 'check-in');

        expect(byCarrier.status).toBe(403);
        expect(byOtherOperator.status).toBe(404);
        expect(await statusOf(id)).toBe('CONFIRMED');
    });
});

describe('no-show fee and waiver', () => {
    it('posts the no-show fee once, waives it with an exact reversal, then refuses a second waiver', async () => {
        const yard = await createBookingYard();
        const id = await seedBooking(yard, dryDoor(yard, 0), { startsInSeconds: -20 * 60 });

        expect(await markNoShow(id)).toBe(true);
        expect(await markNoShow(id)).toBe(false);
        expect(await statusOf(id)).toBe('NO_SHOW');

        const waive = (member: Member) => {
            return request(app)
                .post(`/api/v1/appointments/${id}/waive-fee`)
                .set('Authorization', member.bearer)
                .send({ reason: 'Gate blocked by municipal road work' });
        };

        const byClerk = await waive(yard.clerk);
        const first = await waive(yard.admin);
        const second = await waive(yard.admin);

        expect(byClerk.status).toBe(403);
        expect(first.status).toBe(200);
        expect(second.status).toBe(409);
        expect(second.body.error).toMatchObject({
            code: 'INVALID_STATE',
            details: { status: 'NO_SHOW', reason: 'ALREADY_WAIVED' },
        });
        expect(await eventTypesOf(id)).toEqual(['NO_SHOW', 'FEE_WAIVED']);
        expect(await ledgerLinesOf(id)).toEqual([
            { account: 'CARRIER_RECEIVABLE', direction: 'DEBIT', amountPaise: 150_000 },
            { account: 'NO_SHOW_REVENUE', direction: 'CREDIT', amountPaise: 150_000 },
            { account: 'CARRIER_RECEIVABLE', direction: 'CREDIT', amountPaise: 150_000 },
            { account: 'NO_SHOW_REVENUE', direction: 'DEBIT', amountPaise: 150_000 },
        ]);
    });

    it('leaves a booking that is not due yet alone, and finds no fee to waive on it', async () => {
        const yard = await createBookingYard();
        const id = await seedBooking(yard, dryDoor(yard, 0), { startsInSeconds: -5 * 60 });

        expect(await markNoShow(id)).toBe(false);

        const response = await request(app)
            .post(`/api/v1/appointments/${id}/waive-fee`)
            .set('Authorization', yard.admin.bearer)
            .send({ reason: 'Nothing to waive here' });

        expect(response.status).toBe(409);
        expect(response.body.error.details).toMatchObject({ reason: 'NO_FEE' });
        expect(await statusOf(id)).toBe('CONFIRMED');
    });
});

describe('live yard board', () => {
    it('shows every door lane, the yard queue and when detention starts', async () => {
        const yard = await createBookingYard();
        const otherYard = await createBookingYard();

        // Checked in a minute early, so the detention clock starts at the slot, not at arrival.
        const waiting = await seedBooking(yard, dryDoor(yard, 0), {
            startsInSeconds: 600,
            status: 'CHECKED_IN',
            checkedInSecondsAgo: 60,
        });
        const row = await prisma.appointment.findUniqueOrThrow({ where: { id: waiting } });
        const date = localDateOf(row.startsAt, yard.timezone);
        const board = (member: Member) => {
            return request(app)
                .get(`/api/v1/facilities/${yard.facilityId}/board`)
                .query({ date })
                .set('Authorization', member.bearer);
        };

        const response = await board(yard.clerk);
        const lanes = response.body.data.doors;
        const tile = lanes[0].appointments[0];

        expect(response.status).toBe(200);
        expect(lanes.map((lane: { code: string }) => lane.code)).toEqual(['D01', 'D02']);
        expect(tile).toMatchObject({ id: waiting, status: 'CHECKED_IN' });
        expect(tile.checkedInAt).not.toBeNull();
        expect(Date.parse(tile.detentionStartsAt)).toBe(row.startsAt.getTime() + 120 * 60_000);
        expect(response.body.data.yardQueue.map((item: { id: string }) => item.id)).toEqual([
            waiting,
        ]);

        expect((await board(otherYard.admin)).status).toBe(404);
        expect((await board(yard.dispatcher)).status).toBe(403);
    });
});
