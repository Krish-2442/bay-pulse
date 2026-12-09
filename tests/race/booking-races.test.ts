import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    IST,
    bookingBody,
    createBookingYard,
    dryDoor,
    postBooking,
    postReschedule,
    seedAppointment,
    slotAt,
} from '../helpers/booking-fixtures.js';

interface Crossing {
    forwardId: string;
    forwardTo: string;
    backwardId: string;
    backwardTo: string;
}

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

const clock = (hour: number, minute: number): string => {
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

// Every request in a burst is sent before any response is read, so they really overlap.
describe('booking races', () => {
    it('gives the last free door to exactly one of 12 parallel bookings', async () => {
        const yard = await createBookingYard({ dryDoors: 1 });
        const body = bookingBody(slotAt(IST, 2, '10:00'));

        const responses = await Promise.all(
            Array.from({ length: 12 }, () => postBooking(app, yard, body)),
        );
        const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
        const conflictCodes = responses
            .filter((response) => response.status === 409)
            .map((response) => response.body.error.code);
        const active = await prisma.appointment.count({
            where: { dockDoorId: dryDoor(yard, 0), status: 'CONFIRMED' },
        });

        expect(statuses).toEqual([201, ...Array<number>(11).fill(409)]);
        expect(conflictCodes).toEqual(Array<string>(11).fill('SLOT_UNAVAILABLE'));
        expect(active).toBe(1);
    }, 20_000);

    it('never books past the daily cap when 10 different slots are requested at once', async () => {
        const yard = await createBookingYard({ maxDailyAppointments: 3 });
        const bodies = Array.from({ length: 10 }, (_, index) => {
            return bookingBody(slotAt(IST, 2, clock(8 + index, 0)));
        });

        const responses = await Promise.all(bodies.map((body) => postBooking(app, yard, body)));
        const created = responses.filter((response) => response.status === 201);
        const capped = responses.filter((response) => {
            return response.status === 409 && response.body.error.code === 'DAILY_CAP_REACHED';
        });
        const booked = await prisma.appointment.count({
            where: { dockDoor: { facilityId: yard.facilityId } },
        });

        expect(created).toHaveLength(3);
        expect(capped).toHaveLength(7);
        expect(booked).toBe(3);
    }, 20_000);

    it('runs 8 reschedules crossing two doors in opposite directions with no deadlock', async () => {
        const yard = await createBookingYard();
        const doorOne = dryDoor(yard, 0);
        const doorTwo = dryDoor(yard, 1);
        const crossings: Crossing[] = [];

        // Per pair: "forward" must move door one → two, "backward" door two → one, because a
        // blocker occupies the old door at the new time. Naive old-then-new locking would deadlock.
        for (let pair = 0; pair < 4; pair += 1) {
            const hour = 6 + pair * 2;
            const forwardId = await seedAppointment(yard, doorOne, slotAt(IST, 2, clock(hour, 0)));
            await seedAppointment(yard, doorOne, slotAt(IST, 2, clock(hour, 30)));
            const backwardId = await seedAppointment(
                yard,
                doorTwo,
                slotAt(IST, 2, clock(hour + 1, 0)),
            );
            await seedAppointment(yard, doorTwo, slotAt(IST, 2, clock(hour + 1, 30)));

            crossings.push({
                forwardId,
                forwardTo: slotAt(IST, 2, clock(hour, 30)),
                backwardId,
                backwardTo: slotAt(IST, 2, clock(hour + 1, 30)),
            });
        }

        const responses = await Promise.all(
            crossings.flatMap((crossing) => [
                postReschedule(app, yard.dispatcher, crossing.forwardId, {
                    startsAt: crossing.forwardTo,
                    slotCount: 1,
                }),
                postReschedule(app, yard.dispatcher, crossing.backwardId, {
                    startsAt: crossing.backwardTo,
                    slotCount: 1,
                }),
            ]),
        );
        const overlaps = await prisma.$queryRaw<{ count: number }[]>`
            SELECT count(*)::int AS count
              FROM appointments a
              JOIN appointments b ON b.dock_door_id = a.dock_door_id AND b.id > a.id
             WHERE a.dock_door_id = ANY(${yard.dryDoorIds}::uuid[])
               AND a.status = 'CONFIRMED'
               AND b.status = 'CONFIRMED'
               AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(b.starts_at, b.ends_at, '[)')
        `;
        const moved = await prisma.appointment.findMany({
            where: { id: { in: crossings.flatMap((c) => [c.forwardId, c.backwardId]) } },
            select: { id: true, dockDoorId: true },
        });
        const doorOf = new Map(moved.map((row) => [row.id, row.dockDoorId]));

        // An exhausted deadlock retry would surface as 503; every request must succeed instead.
        expect(responses.map((response) => response.status)).toEqual(Array<number>(8).fill(200));
        expect(overlaps[0]?.count).toBe(0);

        for (const crossing of crossings) {
            expect(doorOf.get(crossing.forwardId)).toBe(doorTwo);
            expect(doorOf.get(crossing.backwardId)).toBe(doorOne);
        }
    }, 20_000);
});
