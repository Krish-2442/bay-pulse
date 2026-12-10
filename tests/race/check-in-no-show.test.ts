import { setTimeout as sleep } from 'node:timers/promises';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { markNoShow } from '../../src/modules/appointments/yard.service.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import { createBookingYard, dryDoor, type BookingYard } from '../helpers/booking-fixtures.js';
import { ownerPool } from '../helpers/db-fixtures.js';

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

/**
 * A confirmed booking whose 15-minute grace period ends `graceEndsInMs` from now on the database
 * clock, the clock both the check-in and the no-show guard read.
 */
const seedBooking = async (
    yard: BookingYard,
    doorId: string,
    graceEndsInMs: number,
): Promise<string> => {
    const id = newId();

    await prisma.$executeRaw`
        INSERT INTO appointments
            (id, dock_door_id, carrier_org_id, starts_at, ends_at, pallet_count, load_reference)
        VALUES (${id}::uuid, ${doorId}::uuid, ${yard.carrierId}::uuid,
                clock_timestamp() - interval '15 minutes' + ${graceEndsInMs}::int * interval '1 millisecond',
                clock_timestamp() + interval '15 minutes' + ${graceEndsInMs}::int * interval '1 millisecond',
                10, 'PO-RACE')
    `;

    return id;
};

const postCheckIn = (yard: BookingYard, appointmentId: string) => {
    return request(app)
        .post(`/api/v1/appointments/${appointmentId}/check-in`)
        .set('Authorization', yard.clerk.bearer);
};

// Every blocked row-lock request shows up as exactly one ungranted lock in pg_locks.
const waitingLockCount = async (): Promise<number> => {
    const result = await ownerPool.query<{ waiting: number }>(
        'SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted',
    );
    return result.rows[0]?.waiting ?? 0;
};

const graceHasEnded = async (graceEndsAt: Date): Promise<boolean> => {
    const result = await ownerPool.query<{ ended: boolean }>(
        'SELECT clock_timestamp() > $1::timestamptz AS ended',
        [graceEndsAt],
    );
    return result.rows[0]?.ended ?? false;
};

/** Polls every 20 ms for up to 3 s. */
const waitUntil = async (condition: () => Promise<boolean>, label: string): Promise<void> => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
        if (await condition()) {
            return;
        }

        await sleep(20);
    }

    throw new Error(`Timed out waiting for ${label}`);
};

const outcomeOf = async (appointmentId: string) => {
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
    const lifecycle = await prisma.appointmentEvent.count({
        where: { appointmentId, eventType: { in: ['CHECKED_IN', 'NO_SHOW'] } },
    });
    const feeLines = await prisma.ledgerEntry.count({ where: { event: { appointmentId } } });

    return { status: row.status, lifecycle, feeLines };
};

const unbalancedJournals = async (appointmentIds: string[]): Promise<number> => {
    const rows = await prisma.$queryRaw<{ unbalanced: number }[]>`
        SELECT count(*)::int AS unbalanced
          FROM (SELECT le.event_id
                  FROM ledger_entries le
                  JOIN appointment_events e ON e.id = le.event_id
                 WHERE e.appointment_id = ANY(${appointmentIds}::uuid[])
                 GROUP BY le.event_id
                HAVING SUM(CASE le.direction WHEN 'DEBIT' THEN le.amount_paise
                                             ELSE -le.amount_paise END) <> 0) AS broken
    `;
    return rows[0]?.unbalanced ?? -1;
};

describe('race 7.3: check-in versus no-show', () => {
    it('lets exactly one of ten parallel check-ins of the same truck win', async () => {
        const yard = await createBookingYard();
        const id = await seedBooking(yard, dryDoor(yard, 0), 10 * 60_000);

        const responses = await Promise.all(
            Array.from({ length: 10 }, () => postCheckIn(yard, id)),
        );
        const statuses = responses.map((response) => response.status).sort((a, b) => a - b);

        expect(statuses).toEqual([200, 409, 409, 409, 409, 409, 409, 409, 409, 409]);
        expect(await outcomeOf(id)).toEqual({ status: 'CHECKED_IN', lifecycle: 1, feeLines: 0 });
    });

    it('never both checks in and writes off a truck when grace ends mid-race', async () => {
        const yard = await createBookingYard({ dryDoors: 3 });
        const ids: string[] = [];

        for (let index = 0; index < 3; index += 1) {
            ids.push(await seedBooking(yard, dryDoor(yard, index), 1_500));
        }

        const latest = await prisma.appointment.aggregate({
            where: { id: { in: ids } },
            _max: { startsAt: true },
        });
        const graceEndsAt = new Date((latest._max.startsAt?.getTime() ?? 0) + 15 * 60_000);

        // Holds all three rows, like a slow transaction elsewhere, so both sides queue up.
        const holder = await ownerPool.connect();
        let checkIns: Promise<request.Response[]>;
        let noShows: Promise<boolean[]>;

        try {
            await holder.query('BEGIN');
            await holder.query(
                'SELECT id FROM appointments WHERE id = ANY($1::uuid[]) FOR UPDATE',
                [ids],
            );

            // Check-ins start before grace ends, so their transaction clock still allows them.
            checkIns = Promise.all(ids.map((id) => postCheckIn(yard, id)));
            await waitUntil(async () => (await waitingLockCount()) === 3, 'check-ins to queue');

            // No-shows start after grace ends, so their transaction clock allows them too.
            await waitUntil(() => graceHasEnded(graceEndsAt), 'grace to end');
            noShows = Promise.all(ids.map((id) => markNoShow(id)));
            await waitUntil(async () => (await waitingLockCount()) === 6, 'no-shows to queue');

            await holder.query('COMMIT');
        } catch (error) {
            await holder.query('ROLLBACK');
            throw error;
        } finally {
            holder.release();
        }

        const checkInResponses = await checkIns;
        const noShowResults = await noShows;

        for (let index = 0; index < ids.length; index += 1) {
            const id = ids[index] ?? '';
            const outcome = await outcomeOf(id);
            const checkedIn = outcome.status === 'CHECKED_IN';

            // Exactly one side won, and money moved only if the no-show won.
            expect(['CHECKED_IN', 'NO_SHOW']).toContain(outcome.status);
            expect(outcome.lifecycle).toBe(1);
            expect(outcome.feeLines).toBe(checkedIn ? 0 : 2);
            expect(checkInResponses[index]?.status).toBe(checkedIn ? 200 : 409);
            expect(noShowResults[index]).toBe(!checkedIn);
        }

        expect(await unbalancedJournals(ids)).toBe(0);
    });
});
