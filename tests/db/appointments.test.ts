import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { requestFingerprint } from '../../src/infra/redis/idempotency.middleware.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { availabilityKey } from '../../src/modules/facilities/availability.service.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    IST,
    bookingBody,
    createBookingYard,
    dryDoor,
    localDay,
    newIdempotencyKey,
    postBooking,
    postCancel,
    postReschedule,
    seedAppointment,
    slotAt,
    zoneWhereLocalHourIs,
    type BookingYard,
    type Member,
} from '../helpers/booking-fixtures.js';
import { facilityData, ownerPool } from '../helpers/db-fixtures.js';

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
        orderBy: { direction: 'asc' },
        select: { account: true, direction: true, amountPaise: true },
    });
};

const postWalkIn = (yard: BookingYard, member: Member, carrierOrgId: string, slotCount = 1) => {
    const body = { carrierOrgId, doorType: 'DRY', slotCount, palletCount: 8, loadReference: 'W7' };

    return request(app)
        .post(`/api/v1/facilities/${yard.facilityId}/walk-ins`)
        .set('Authorization', member.bearer)
        .set('Idempotency-Key', newIdempotencyKey())
        .send(body);
};

// Holds the facility row from the owner connection, like a slow transaction elsewhere would.
const whileFacilityLocked = async <T>(facilityId: string, work: () => Promise<T>): Promise<T> => {
    const holder = await ownerPool.connect();

    try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM facilities WHERE id = $1 FOR UPDATE', [facilityId]);
        return await work();
    } finally {
        await holder.query('ROLLBACK');
        holder.release();
    }
};

const idsOf = (page: { items: { id: string }[] }): string[] => {
    return page.items.map((item) => item.id);
};

describe('booking', () => {
    it('assigns the first free door in id order, then 409 once every door is taken', async () => {
        const yard = await createBookingYard();
        const date = localDay(IST, 2);
        const body = bookingBody(slotAt(IST, 2, '10:00'), { slotCount: 2 });
        const gridKey = availabilityKey(yard.facilityId, date, 'DRY');
        await redis.set(gridKey, '{}', 'EX', 60);

        const first = await postBooking(app, yard, body);
        const gridKeyAfterCommit = await redis.exists(gridKey);
        const second = await postBooking(app, yard, body);
        const third = await postBooking(app, yard, body);
        const events = await prisma.appointmentEvent.findMany({
            where: { appointmentId: first.body.data.id },
        });

        expect(first.status).toBe(201);
        expect(first.body.data).toMatchObject({
            facilityId: yard.facilityId,
            timezone: IST,
            dockDoorId: dryDoor(yard, 0),
            doorCode: 'D01',
            carrierOrgId: yard.carrierId,
            startsAt: body.startsAt,
            endsAt: slotAt(IST, 2, '11:00'),
            status: 'CONFIRMED',
            isWalkIn: false,
        });
        expect(gridKeyAfterCommit).toBe(0);
        expect(second.body.data.dockDoorId).toBe(dryDoor(yard, 1));
        expect(third.status).toBe(409);
        expect(third.body.error.code).toBe('SLOT_UNAVAILABLE');
        expect(events.map((event) => event.eventType)).toEqual(['CONFIRMED']);
        expect(events[0]?.actorUserId).toBe(yard.dispatcher.userId);
    });

    it('enforces the slot grid, closing time, slot limit, horizon and 30-minute notice', async () => {
        const yard = await createBookingYard();
        const proYard = await createBookingYard({ pro: true });
        const zone = zoneWhereLocalHourIs(12);
        const middayYard = await createBookingYard({ timezone: zone });
        const twoSlots = { slotCount: 2 };
        const fiveSlots = { slotCount: 5 };

        const misaligned = await postBooking(app, yard, bookingBody(slotAt(IST, 2, '10:10')));
        const late = await postBooking(app, yard, bookingBody(slotAt(IST, 2, '21:30'), twoSlots));
        const tooMany = await postBooking(
            app,
            yard,
            bookingBody(slotAt(IST, 2, '10:00'), fiveSlots),
        );
        const freeDay7 = await postBooking(app, yard, bookingBody(slotAt(IST, 7, '10:00')));
        const proDay29 = await postBooking(app, proYard, bookingBody(slotAt(IST, 29, '10:00')));
        // 12:00 local has already started in this zone, so it is always inside the notice period.
        const tooSoon = await postBooking(app, middayYard, bookingBody(slotAt(zone, 0, '12:00')));

        expect(misaligned.status).toBe(422);
        expect(misaligned.body.error.code).toBe('OUTSIDE_OPERATING_HOURS');
        expect(late.body.error.code).toBe('OUTSIDE_OPERATING_HOURS');
        expect(tooMany.status).toBe(400);
        expect(tooMany.body.error.details.issues[0].path).toBe('slotCount');
        expect(freeDay7.status).toBe(422);
        expect(freeDay7.body.error.code).toBe('OUTSIDE_BOOKING_HORIZON');
        expect(proDay29.status).toBe(201);
        expect(tooSoon.status).toBe(422);
        expect(tooSoon.body.error.code).toBe('BOOKING_NOTICE_TOO_SHORT');
    });

    it('stops at the daily cap, and a cancelled booking frees its place', async () => {
        const yard = await createBookingYard({ maxDailyAppointments: 2 });
        const date = localDay(IST, 2);

        const first = await postBooking(app, yard, bookingBody(slotAt(IST, 2, '09:00')));
        await postBooking(app, yard, bookingBody(slotAt(IST, 2, '10:00')));
        const full = await postBooking(app, yard, bookingBody(slotAt(IST, 2, '11:00')));
        const nextDay = await postBooking(app, yard, bookingBody(slotAt(IST, 3, '11:00')));
        await postCancel(app, yard.dispatcher, first.body.data.id);
        const afterCancel = await postBooking(app, yard, bookingBody(slotAt(IST, 2, '11:00')));

        expect(full.status).toBe(409);
        expect(full.body.error.code).toBe('DAILY_CAP_REACHED');
        expect(full.body.error.details).toEqual({ date, limit: 2 });
        expect(nextDay.status).toBe(201);
        expect(afterCancel.status).toBe(201);
    });

    it('books only the first 4 active doors of the oldest facility on the Free plan', async () => {
        const yard = await createBookingYard({ dryDoors: 5 });
        const newer = await prisma.facility.create({ data: facilityData(yard.operatorId) });
        const newerDoor = { facilityId: newer.id, code: 'N01', doorType: 'DRY' as const };
        await prisma.dockDoor.create({ data: newerDoor });
        const body = bookingBody(slotAt(IST, 2, '10:00'));

        const statuses: number[] = [];
        const doors: string[] = [];

        for (let attempt = 0; attempt < 5; attempt += 1) {
            const response = await postBooking(app, yard, body);
            statuses.push(response.status);
            doors.push(response.body.data?.dockDoorId);
        }

        const atNewer = await postBooking(app, { ...yard, facilityId: newer.id }, body);

        expect(statuses).toEqual([201, 201, 201, 201, 409]);
        expect(doors.slice(0, 4)).toEqual(yard.dryDoorIds.slice(0, 4));
        expect(atNewer.status).toBe(409);
        expect(atNewer.body.error.code).toBe('SLOT_UNAVAILABLE');
    });

    it('enforces roles and hides other tenants behind 404', async () => {
        const yard = await createBookingYard();
        const stranger = await createBookingYard();
        const body = bookingBody(slotAt(IST, 2, '10:00'));
        const booked = await postBooking(app, yard, body);
        const id = booked.body.data.id as string;
        const bookUrl = `/api/v1/facilities/${yard.facilityId}/appointments`;
        const moveTo = { startsAt: slotAt(IST, 2, '12:00'), slotCount: 1 };

        const asClerk = await request(app)
            .post(bookUrl)
            .set('Authorization', yard.clerk.bearer)
            .set('Idempotency-Key', newIdempotencyKey())
            .send(body);
        const withoutKey = await request(app)
            .post(bookUrl)
            .set('Authorization', yard.dispatcher.bearer)
            .send(body);
        const ownClerkRead = await request(app)
            .get(`/api/v1/appointments/${id}`)
            .set('Authorization', yard.clerk.bearer);
        const strangerRead = await request(app)
            .get(`/api/v1/appointments/${id}`)
            .set('Authorization', stranger.dispatcher.bearer);
        const strangerCancel = await postCancel(app, stranger.admin, id);
        const strangerMove = await postReschedule(app, stranger.dispatcher, id, moveTo);
        const clerkCancel = await postCancel(app, yard.clerk, id);
        const unknownFacility = await postBooking(app, { ...yard, facilityId: newId() }, body);

        expect(asClerk.status).toBe(403);
        expect(withoutKey.status).toBe(400);
        expect(withoutKey.body.error.details).toEqual({ header: 'Idempotency-Key' });
        expect(ownClerkRead.status).toBe(200);
        expect(strangerRead.status).toBe(404);
        expect(strangerCancel.status).toBe(404);
        expect(strangerMove.status).toBe(404);
        expect(clerkCancel.status).toBe(403);
        expect(unknownFacility.status).toBe(404);
    });
});

describe('reschedule and cancel', () => {
    it('reschedules, records both slots, and drops exactly the two stale grids', async () => {
        const yard = await createBookingYard();
        const booked = await postBooking(app, yard, bookingBody(slotAt(IST, 2, '10:00')));
        const id = booked.body.data.id as string;
        const staleKeys = [
            availabilityKey(yard.facilityId, localDay(IST, 2), 'DRY'),
            availabilityKey(yard.facilityId, localDay(IST, 3), 'DRY'),
        ];
        const untouchedKeys = [
            availabilityKey(yard.facilityId, localDay(IST, 3), 'REEFER'),
            availabilityKey(yard.facilityId, localDay(IST, 4), 'DRY'),
        ];

        for (const key of [...staleKeys, ...untouchedKeys]) {
            await redis.set(key, '{}', 'EX', 60);
        }

        const moveTo = { startsAt: slotAt(IST, 3, '14:00'), slotCount: 2 };
        const moved = await postReschedule(app, yard.dispatcher, id, moveTo);
        const rescheduled = await prisma.appointmentEvent.findFirst({
            where: { appointmentId: id, eventType: 'RESCHEDULED' },
        });

        expect(moved.status).toBe(200);
        expect(moved.body.data).toMatchObject({
            startsAt: slotAt(IST, 3, '14:00'),
            endsAt: slotAt(IST, 3, '15:00'),
            status: 'CONFIRMED',
        });
        expect(await redis.exists(...staleKeys)).toBe(0);
        expect(await redis.exists(...untouchedKeys)).toBe(2);
        expect(await eventTypesOf(id)).toEqual(['CONFIRMED', 'RESCHEDULED']);
        expect(rescheduled?.details).toMatchObject({
            from: { startsAt: slotAt(IST, 2, '10:00') },
            to: { startsAt: slotAt(IST, 3, '14:00') },
        });
    });

    it('refuses to reschedule inside the late-cancel window or after a cancel', async () => {
        const zone = zoneWhereLocalHourIs(12);
        const yard = await createBookingYard({ timezone: zone });
        const moveTo = { startsAt: slotAt(zone, 2, '10:00'), slotCount: 1 };
        // About two hours ahead: inside the 240-minute window, so the API would not book it.
        const soonId = await seedAppointment(yard, dryDoor(yard, 0), slotAt(zone, 0, '14:00'));
        const booked = await postBooking(app, yard, bookingBody(slotAt(zone, 2, '09:00')));
        await postCancel(app, yard.dispatcher, booked.body.data.id);

        const late = await postReschedule(app, yard.dispatcher, soonId, moveTo);
        const cancelled = await postReschedule(app, yard.dispatcher, booked.body.data.id, moveTo);

        expect(late.status).toBe(422);
        expect(late.body.error.code).toBe('INSIDE_LATE_CANCEL_WINDOW');
        expect(cancelled.status).toBe(409);
        expect(cancelled.body.error.code).toBe('INVALID_STATE');
        expect(cancelled.body.error.details.status).toBe('CANCELLED');
    });

    it('charges the late-cancel fee only to a carrier inside the window, once', async () => {
        const zone = zoneWhereLocalHourIs(12);
        const yard = await createBookingYard({ timezone: zone });
        const soon = slotAt(zone, 0, '14:00');
        const carrierLateId = await seedAppointment(yard, dryDoor(yard, 0), soon);
        const operatorLateId = await seedAppointment(yard, dryDoor(yard, 1), soon);
        const early = await postBooking(app, yard, bookingBody(slotAt(zone, 2, '10:00')));

        const carrierLate = await postCancel(app, yard.dispatcher, carrierLateId);
        const operatorLate = await postCancel(app, yard.admin, operatorLateId);
        const carrierEarly = await postCancel(app, yard.dispatcher, early.body.data.id);
        const twice = await postCancel(app, yard.dispatcher, carrierLateId);
        const rebooked = await postBooking(app, yard, bookingBody(soon));

        expect(carrierLate.status).toBe(200);
        expect(carrierLate.body.data.status).toBe('CANCELLED');
        expect(await ledgerLinesOf(carrierLateId)).toEqual([
            { account: 'CARRIER_RECEIVABLE', direction: 'DEBIT', amountPaise: 75_000 },
            { account: 'LATE_CANCEL_REVENUE', direction: 'CREDIT', amountPaise: 75_000 },
        ]);
        expect(operatorLate.status).toBe(200);
        expect(await ledgerLinesOf(operatorLateId)).toEqual([]);
        expect(carrierEarly.status).toBe(200);
        expect(await ledgerLinesOf(early.body.data.id)).toEqual([]);
        expect(twice.status).toBe(409);
        expect(twice.body.error.details.status).toBe('CANCELLED');
        expect(rebooked.body.data.dockDoorId).toBe(dryDoor(yard, 0));
    });
});

describe('cancel after the grace period', () => {
    it('refuses a carrier, who would swap the no-show fee for the smaller cancel fee', async () => {
        const yard = await createBookingYard();
        const twentyMinutesAgo = new Date(Date.now() - 20 * 60_000).toISOString();
        const appointmentId = await seedAppointment(yard, dryDoor(yard, 0), twentyMinutesAgo);

        const response = await postCancel(app, yard.dispatcher, appointmentId);
        const row = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('INVALID_STATE');
        expect(response.body.error.details).toEqual({
            status: 'CONFIRMED',
            reason: 'GRACE_PERIOD_ENDED',
        });
        expect(row.status).toBe('CONFIRMED');
        expect(await ledgerLinesOf(appointmentId)).toEqual([]);
    });
});

describe('walk-ins', () => {
    it('books and checks in at the current slot, and refuses a run past closing', async () => {
        const zone = zoneWhereLocalHourIs(12);
        const yard = await createBookingYard({ timezone: zone });
        const closing = await createBookingYard({ timezone: zone, closesAt: '13:00' });

        const created = await postWalkIn(yard, yard.clerk, yard.carrierId);
        const pastClosing = await postWalkIn(closing, closing.clerk, closing.carrierId, 4);
        const unknownCarrier = await postWalkIn(yard, yard.clerk, newId());
        const asCarrier = await postWalkIn(yard, yard.dispatcher, yard.carrierId);
        const otherOperator = await postWalkIn(yard, closing.clerk, yard.carrierId);

        expect(created.status).toBe(201);
        expect(created.body.data).toMatchObject({
            status: 'CHECKED_IN',
            isWalkIn: true,
            carrierOrgId: yard.carrierId,
            dockDoorId: dryDoor(yard, 0),
        });
        expect(Date.parse(created.body.data.startsAt)).toBeLessThanOrEqual(Date.now());
        expect(await eventTypesOf(created.body.data.id)).toEqual(['CONFIRMED', 'CHECKED_IN']);
        expect(pastClosing.status).toBe(422);
        expect(pastClosing.body.error.code).toBe('OUTSIDE_OPERATING_HOURS');
        expect(unknownCarrier.status).toBe(404);
        expect(asCarrier.status).toBe(403);
        expect(otherOperator.status).toBe(404);
    });
});

describe('idempotency on booking', () => {
    it('replays a retry, refuses a reused key and reports a request still in flight', async () => {
        const yard = await createBookingYard();
        const body = bookingBody(slotAt(IST, 2, '10:00'));
        const key = newIdempotencyKey();

        const first = await postBooking(app, yard, body, key);
        const replay = await postBooking(app, yard, body, key);
        const reused = await postBooking(app, yard, { ...body, palletCount: 20 }, key);
        const booked = await prisma.appointment.count({
            where: { dockDoor: { facilityId: yard.facilityId } },
        });

        const pendingKey = newIdempotencyKey();
        const fingerprint = requestFingerprint({
            method: 'POST',
            route: '/api/v1/facilities/:fid/appointments',
            params: { fid: yard.facilityId },
            body,
        });
        const inFlight = JSON.stringify({ state: 'IN_FLIGHT', fingerprint });
        await redis.set(`idem:${yard.carrierId}:${pendingKey}`, inFlight, 'PX', 60_000);
        const duplicate = await postBooking(app, yard, body, pendingKey);

        expect(first.status).toBe(201);
        expect(replay.status).toBe(201);
        expect(replay.headers['idempotent-replayed']).toBe('true');
        expect(replay.body).toEqual(first.body);
        expect(reused.status).toBe(422);
        expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(booked).toBe(1);
        expect(duplicate.status).toBe(409);
        expect(duplicate.body.error.code).toBe('REQUEST_IN_PROGRESS');
        expect(duplicate.headers['retry-after']).toBe('1');
    });

    it('releases the key after a 503 so the same retry can succeed', async () => {
        const yard = await createBookingYard();
        const body = bookingBody(slotAt(IST, 2, '10:00'));
        const key = newIdempotencyKey();

        // The app role's 3 s lock_timeout fires while the facility row is held: 55P03, then 503.
        const blocked = await whileFacilityLocked(yard.facilityId, () => {
            return postBooking(app, yard, body, key);
        });
        const keyAfterFailure = await redis.exists(`idem:${yard.carrierId}:${key}`);
        const retried = await postBooking(app, yard, body, key);

        expect(blocked.status).toBe(503);
        expect(blocked.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
        expect(keyAfterFailure).toBe(0);
        expect(retried.status).toBe(201);
        expect(retried.headers['idempotent-replayed']).toBeUndefined();
    }, 15_000);
});

describe('appointment reads', () => {
    it('lists per tenant newest first, with cursors and local-date filters', async () => {
        const yard = await createBookingYard();
        const other = await createBookingYard();
        const day3 = localDay(IST, 3);
        const older = await postBooking(app, yard, bookingBody(slotAt(IST, 2, '09:00')));
        const newer = await postBooking(app, yard, bookingBody(slotAt(IST, 3, '09:00')));
        await postBooking(app, other, bookingBody(slotAt(IST, 2, '09:00')));
        const carrier = await prisma.organization.findUniqueOrThrow({
            where: { id: yard.carrierId },
        });

        const list = (member: Member, query: Record<string, string | number>) => {
            return request(app)
                .get('/api/v1/appointments')
                .query(query)
                .set('Authorization', member.bearer);
        };
        const asCarrier = await list(yard.dispatcher, {});
        const firstPage = await list(yard.admin, { limit: 1 });
        const cursor = firstPage.body.data.nextCursor as string;
        const secondPage = await list(yard.admin, { limit: 1, cursor });
        const onDay3 = await list(yard.clerk, { from: day3, to: day3 });
        const events = await request(app)
            .get(`/api/v1/appointments/${older.body.data.id}/events`)
            .set('Authorization', yard.clerk.bearer);
        const carriers = await request(app)
            .get('/api/v1/carriers')
            .query({ q: carrier.name.slice(-8) })
            .set('Authorization', yard.clerk.bearer);

        expect(idsOf(asCarrier.body.data)).toEqual([newer.body.data.id, older.body.data.id]);
        expect(idsOf(firstPage.body.data)).toEqual([newer.body.data.id]);
        expect(idsOf(secondPage.body.data)).toEqual([older.body.data.id]);
        expect(secondPage.body.data.nextCursor).toBeNull();
        expect(idsOf(onDay3.body.data)).toEqual([newer.body.data.id]);
        expect(events.body.data.items).toMatchObject([
            { eventType: 'CONFIRMED', actorUserId: yard.dispatcher.userId },
        ]);
        expect(carriers.body.data.items).toEqual([{ id: yard.carrierId, name: carrier.name }]);
    });
});
