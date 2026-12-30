import { argon2Sync, timingSafeEqual } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import {
    buildSeedPlan,
    DEMO_PASSWORD,
    SEED_BOOKING_CODE,
    seedReferenceData,
    type SeedPlan,
    type SeedResult,
} from '../../prisma/seed.js';
import { topUpDemoData } from '../../src/demo-top-up.js';
import { prisma } from '../../src/infra/db/prisma-client.js';

const ANCHOR_DATE = '2026-06-15';

const idsOf = (rows: { id?: string }[]): string[] =>
    rows.map((row) => row.id).filter((id): id is string => id !== undefined);

const verifyArgon2id = (password: string, encoded: string): boolean => {
    const [, algorithm, , params = '', salt = '', hash = ''] = encoded.split('$');
    const settings = Object.fromEntries(params.split(',').map((pair) => pair.split('=')));
    const expected = Buffer.from(hash, 'base64');

    if (algorithm !== 'argon2id') {
        return false;
    }

    const derived = argon2Sync('argon2id', {
        message: password,
        nonce: Buffer.from(salt, 'base64'),
        memory: Number(settings.m),
        passes: Number(settings.t),
        parallelism: Number(settings.p),
        tagLength: expected.length,
    });

    return timingSafeEqual(derived, expected);
};

describe('reference seed (Bhiwandi DC-1)', () => {
    let plan: SeedPlan;
    let firstRun: SeedResult;

    beforeAll(async () => {
        plan = buildSeedPlan(ANCHOR_DATE);
        firstRun = await seedReferenceData(prisma, ANCHOR_DATE);
    }, 30_000);

    it('plans identical rows with unique ids for the same anchor date', () => {
        expect(buildSeedPlan(ANCHOR_DATE)).toEqual(plan);

        const allIds = Object.values(plan).flatMap((rows: { id?: string }[]) => idsOf(rows));
        expect(new Set(allIds).size).toBe(allIds.length);
    });

    it('inserts every planned row once and skips a second run', async () => {
        const secondRun = await seedReferenceData(prisma, ANCHOR_DATE);

        expect(firstRun.status).toBe('seeded');
        expect(firstRun.rows.dockDoors).toBe(12);
        expect(firstRun.rows.appointments).toBeGreaterThan(400);
        expect(secondRun.status).toBe('skipped');
        expect(secondRun.rows.appointments).toBe(0);

        const stored = {
            appointments: await prisma.appointment.count({
                where: { id: { in: idsOf(plan.appointments) } },
            }),
            appointmentEvents: await prisma.appointmentEvent.count({
                where: { id: { in: idsOf(plan.appointmentEvents) } },
            }),
            ledgerEntries: await prisma.ledgerEntry.count({
                where: { id: { in: idsOf(plan.ledgerEntries) } },
            }),
            payments: await prisma.payment.count({ where: { id: { in: idsOf(plan.payments) } } }),
        };

        expect(stored).toEqual({
            appointments: plan.appointments.length,
            appointmentEvents: plan.appointmentEvents.length,
            ledgerEntries: plan.ledgerEntries.length,
            payments: plan.payments.length,
        });
    });

    it('keeps every appointment status equal to its latest lifecycle event', async () => {
        const drifted = await prisma.$queryRaw<{ id: string }[]>`
            SELECT a.id
            FROM appointments a
            JOIN dock_doors d ON d.id = a.dock_door_id
            JOIN facilities f ON f.id = d.facility_id
            CROSS JOIN LATERAL (
                SELECT e.event_type::text AS event_type
                FROM appointment_events e
                WHERE e.appointment_id = a.id
                  AND e.event_type::text IN
                      ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR', 'COMPLETED', 'CANCELLED', 'NO_SHOW')
                ORDER BY e.occurred_at DESC, e.id DESC
                LIMIT 1
            ) latest
            WHERE f.booking_code = ${SEED_BOOKING_CODE}
              AND a.status::text <> latest.event_type
        `;

        expect(drifted).toEqual([]);
    });

    it('books slot-aligned visits inside opening hours and the per-booking slot limit', async () => {
        const [result] = await prisma.$queryRaw<{ total: number; invalid: number }[]>`
            SELECT count(*)::int AS total,
                   count(*) FILTER (WHERE
                       (a.starts_at AT TIME ZONE f.timezone)::time < f.opens_at
                       OR (a.ends_at AT TIME ZONE f.timezone)::time > f.closes_at
                       OR (a.starts_at AT TIME ZONE f.timezone)::date
                          <> (a.ends_at AT TIME ZONE f.timezone)::date
                       OR extract(epoch FROM (a.starts_at AT TIME ZONE f.timezone)::time - f.opens_at)::int
                          % (f.slot_minutes * 60) <> 0
                       OR extract(epoch FROM a.ends_at - a.starts_at)::int % (f.slot_minutes * 60) <> 0
                       OR a.ends_at - a.starts_at > make_interval(mins => f.slot_minutes * f.max_slots_per_booking)
                   )::int AS invalid
            FROM appointments a
            JOIN dock_doors d ON d.id = a.dock_door_id
            JOIN facilities f ON f.id = d.facility_id
            WHERE f.booking_code = ${SEED_BOOKING_CODE}
        `;

        expect(result?.total).toBeGreaterThan(400);
        expect(result?.invalid).toBe(0);
    });

    it('posts lumper and detention exactly as the departure rules compute them in SQL', async () => {
        const [result] = await prisma.$queryRaw<
            { completed: number; mismatched: number; detained: number }[]
        >`
            WITH visits AS (
                SELECT done.id AS event_id,
                       a.pallet_count * f.lumper_pallet_paise AS lumper,
                       floor(greatest(0,
                           floor(extract(epoch FROM done.occurred_at
                               - greatest(arrived.occurred_at, a.starts_at)) / 60) - f.free_minutes
                       ) / 15) * f.detention_block_paise AS detention
                FROM appointments a
                JOIN dock_doors d ON d.id = a.dock_door_id
                JOIN facilities f ON f.id = d.facility_id
                JOIN appointment_events arrived
                  ON arrived.appointment_id = a.id AND arrived.event_type = 'CHECKED_IN'
                JOIN appointment_events done
                  ON done.appointment_id = a.id AND done.event_type = 'COMPLETED'
                WHERE f.booking_code = ${SEED_BOOKING_CODE}
            ),
            posted AS (
                SELECT l.event_id,
                       coalesce(sum(l.amount_paise) FILTER (WHERE l.account = 'LUMPER_REVENUE'), 0)
                           AS lumper,
                       coalesce(sum(l.amount_paise) FILTER (WHERE l.account = 'DETENTION_EXPENSE'), 0)
                           AS detention
                FROM ledger_entries l
                JOIN visits v ON v.event_id = l.event_id
                GROUP BY l.event_id
            )
            SELECT count(*)::int AS completed,
                   count(*) FILTER (WHERE v.lumper <> coalesce(p.lumper, 0)
                       OR v.detention <> coalesce(p.detention, 0))::int AS mismatched,
                   count(*) FILTER (WHERE v.detention > 0)::int AS detained
            FROM visits v
            LEFT JOIN posted p ON p.event_id = v.event_id
        `;

        expect(result?.completed).toBeGreaterThan(300);
        expect(result?.mismatched).toBe(0);
        expect(result?.detained).toBeGreaterThan(0);
    });

    it('clears the carrier balance to exactly zero at every settlement capture', async () => {
        const [result] = await prisma.$queryRaw<
            { captures: number; uncleared: number; amount_mismatches: number }[]
        >`
            WITH receivable AS (
                SELECT a.carrier_org_id, e.id AS event_id, e.event_type, e.payment_id, e.occurred_at,
                       CASE l.direction WHEN 'DEBIT' THEN l.amount_paise ELSE -l.amount_paise END
                           AS signed_paise
                FROM ledger_entries l
                JOIN appointment_events e ON e.id = l.event_id
                JOIN appointments a ON a.id = e.appointment_id
                JOIN dock_doors d ON d.id = a.dock_door_id
                JOIN facilities f ON f.id = d.facility_id
                WHERE l.account = 'CARRIER_RECEIVABLE' AND f.booking_code = ${SEED_BOOKING_CODE}
            ),
            running AS (
                SELECT event_type, payment_id, signed_paise,
                       sum(signed_paise) OVER (
                           PARTITION BY carrier_org_id ORDER BY occurred_at, event_id
                       ) AS balance_paise
                FROM receivable
            )
            SELECT count(*)::int AS captures,
                   count(*) FILTER (WHERE r.balance_paise <> 0)::int AS uncleared,
                   count(*) FILTER (WHERE p.amount_paise <> -r.signed_paise)::int
                       AS amount_mismatches
            FROM running r
            JOIN payments p ON p.id = r.payment_id
            WHERE r.event_type = 'PAYMENT_CAPTURED'
        `;

        expect(result?.captures).toBeGreaterThanOrEqual(5);
        expect(result?.uncleared).toBe(0);
        expect(result?.amount_mismatches).toBe(0);
    });

    it('creates one login-ready user per role with a verifiable argon2id hash', async () => {
        const users = await prisma.user.findMany({
            where: { id: { in: idsOf(plan.users) } },
            select: { role: true, passwordHash: true, emailVerifiedAt: true },
        });
        const roles = users.map((user) => user.role).sort();
        const hashes = new Set(users.map((user) => user.passwordHash));

        expect(roles).toEqual([
            'CARRIER_DISPATCHER',
            'CARRIER_DISPATCHER',
            'CARRIER_DISPATCHER',
            'GATE_CLERK',
            'OPERATOR_ADMIN',
            'PLATFORM_ADMIN',
        ]);
        expect(users.every((user) => user.emailVerifiedAt !== null)).toBe(true);
        expect(hashes.size).toBe(1);
        expect(verifyArgon2id(DEMO_PASSWORD, [...hashes][0] ?? '')).toBe(true);
        expect(verifyArgon2id('wrong-password', [...hashes][0] ?? '')).toBe(false);
    });

    // Last in this file: it changes the seeded rows the checks above read.
    it('is kept usable by the demo top-up long after its last seeded day', async () => {
        const result = await topUpDemoData({ demoMode: true, bookingCode: SEED_BOOKING_CODE });
        const upcoming = await prisma.appointment.findMany({
            where: {
                dockDoor: { facility: { bookingCode: SEED_BOOKING_CODE } },
                startsAt: { gt: new Date() },
            },
            select: { dockDoor: { select: { doorType: true } } },
        });
        const doorTypes = new Set(upcoming.map((booking) => booking.dockDoor.doorType));

        expect(result?.completed).toBeGreaterThan(50);
        expect(result?.booked).toBe(upcoming.length);
        expect(result?.proExtended).toBe(true);
        expect(doorTypes).toEqual(new Set(['DRY', 'REEFER']));
    });
});
