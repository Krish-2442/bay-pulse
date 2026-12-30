import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SEED_BOOKING_CODE } from '../../prisma/seed.js';
import { BOOKINGS_PER_DAY, DEMO_BOOKING_CODE, topUpDemoData } from '../../src/demo-top-up.js';
import type { AppointmentStatus, DoorType } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { getQueue, QUEUE_NAMES } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { entitlementsKey } from '../../src/modules/billing/entitlements.service.js';
import { availabilityKey } from '../../src/modules/facilities/availability.service.js';
import { balanceKey } from '../../src/modules/ledger/ledger.service.js';
import { newId } from '../../src/shared/ids.js';
import { localDay, memberOf, slotAt } from '../helpers/booking-fixtures.js';
import { bookingCode, facilityData, gatewayOrderId, plusMinutes } from '../helpers/db-fixtures.js';
import { createOrganization, grantPro } from '../helpers/redis-fixtures.js';

const IST = 'Asia/Kolkata';
const DAY_SECONDS = 24 * 60 * 60;
const OVERDUE_PER_DOOR_TYPE = 8;

interface DemoYard {
    code: string;
    operatorId: string;
    facilityId: string;
    clerkId: string;
    carrierId: string;
    dispatcherId: string;
    dryDoorId: string;
    reeferDoorId: string;
}

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await closeRedis();
});

/** A visit booked for yesterday or earlier, with the events its status implies. */
const bookVisit = async (
    yard: DemoYard,
    dockDoorId: string,
    startsAt: string,
    status: AppointmentStatus = 'CONFIRMED',
    carrierOrgId = yard.carrierId,
): Promise<string> => {
    const start = new Date(startsAt);
    const appointment = await prisma.appointment.create({
        data: {
            dockDoorId,
            carrierOrgId,
            startsAt: start,
            endsAt: plusMinutes(start, 60),
            palletCount: 10,
            loadReference: 'PO-OVERDUE',
            status,
        },
    });
    const events = [{ eventType: 'CONFIRMED' as const, occurredAt: plusMinutes(start, -600) }];
    const arrivals = [];

    if (status !== 'CONFIRMED') {
        arrivals.push({ eventType: 'CHECKED_IN' as const, occurredAt: plusMinutes(start, -5) });
    }

    if (status === 'AT_DOOR') {
        arrivals.push({ eventType: 'AT_DOOR' as const, occurredAt: plusMinutes(start, 3) });
    }

    await prisma.appointmentEvent.createMany({
        data: [...events, ...arrivals].map((event) => ({
            id: newId(),
            appointmentId: appointment.id,
            actorUserId: yard.clerkId,
            ...event,
        })),
    });

    return appointment.id;
};

const addDoors = async (facilityId: string, doorType: DoorType, codes: string[]) => {
    const ids: string[] = [];

    for (const code of codes) {
        const door = await prisma.dockDoor.create({ data: { facilityId, code, doorType } });
        ids.push(door.id);
    }

    return ids[0] ?? '';
};

/** One facility like the seeded one: dry and cold-chain doors, a clerk and a .test dispatcher. */
const createDemoYard = async (proSecondsLeft = 20 * DAY_SECONDS): Promise<DemoYard> => {
    const operatorId = await createOrganization('OPERATOR');
    const carrierId = await createOrganization('CARRIER');
    const code = bookingCode();
    await grantPro(operatorId, proSecondsLeft);

    const facility = await prisma.facility.create({
        data: { ...facilityData(operatorId), bookingCode: code },
    });
    const dispatcher = await prisma.user.create({
        data: {
            email: `dispatch.${newId()}@demo-carrier.test`,
            displayName: 'Imran Shaikh',
            organizationId: carrierId,
            role: 'CARRIER_DISPATCHER',
            emailVerifiedAt: new Date(),
        },
    });
    const clerk = await memberOf(operatorId, 'GATE_CLERK');

    return {
        code,
        operatorId,
        facilityId: facility.id,
        clerkId: clerk.userId,
        carrierId,
        dispatcherId: dispatcher.id,
        dryDoorId: await addDoors(facility.id, 'DRY', ['D01', 'D02', 'D03', 'D04']),
        reeferDoorId: await addDoors(facility.id, 'REEFER', ['R01', 'R02']),
    };
};

const addOverdueVisits = async (yard: DemoYard): Promise<string[]> => {
    const ids: string[] = [];

    for (const doorId of [yard.dryDoorId, yard.reeferDoorId]) {
        for (let hour = 0; hour < OVERDUE_PER_DOOR_TYPE; hour += 1) {
            const startsAt = slotAt(IST, -1, `${String(8 + hour).padStart(2, '0')}:00`);
            ids.push(await bookVisit(yard, doorId, startsAt));
        }
    }

    return ids;
};

const topUp = (yard: DemoYard) => topUpDemoData({ demoMode: true, bookingCode: yard.code });

const rowCounts = async (yard: DemoYard) => {
    const appointment = { dockDoor: { facilityId: yard.facilityId } };

    return {
        appointments: await prisma.appointment.count({ where: appointment }),
        events: await prisma.appointmentEvent.count({ where: { appointment } }),
        ledgerEntries: await prisma.ledgerEntry.count({ where: { event: { appointment } } }),
        subscriptions: await prisma.subscription.count({
            where: { organizationId: yard.operatorId },
        }),
    };
};

const queuedJobs = async (): Promise<Record<string, number>> => {
    const totals: Record<string, number> = {};

    for (const name of QUEUE_NAMES) {
        totals[name] = await getQueue(name).getJobCountByTypes('waiting', 'delayed', 'active');
    }

    return totals;
};

describe('demo top-up', () => {
    it('completes most overdue bookings with one balanced journal each', async () => {
        const yard = await createDemoYard();
        const overdue = await addOverdueVisits(yard);

        const result = await topUp(yard);

        const visits = await prisma.appointment.findMany({
            where: { id: { in: overdue } },
            include: {
                events: { include: { ledgerEntries: true }, orderBy: { occurredAt: 'asc' } },
            },
        });
        const completed = visits.filter((visit) => visit.status === 'COMPLETED');
        const left = visits.filter((visit) => visit.status === 'CONFIRMED');

        expect(result?.completed).toBe(completed.length);
        expect(completed.length + left.length).toBe(overdue.length);
        expect(completed.length).toBeGreaterThan(overdue.length / 2);

        for (const visit of completed) {
            const steps = visit.events.map((event) => event.eventType);
            const departure = visit.events.at(-1);
            const lines = departure?.ledgerEntries ?? [];

            expect(steps).toEqual(['CONFIRMED', 'CHECKED_IN', 'AT_DOOR', 'COMPLETED']);
            expect(departure?.occurredAt.getTime()).toBeLessThanOrEqual(visit.endsAt.getTime());
            expect(lines.map((line) => `${line.direction} ${line.account}`).sort()).toEqual([
                'CREDIT LUMPER_REVENUE',
                'DEBIT CARRIER_RECEIVABLE',
            ]);
            // 10 pallets at 2,500 paise on both sides.
            expect(lines.map((line) => line.amountPaise)).toEqual([25_000, 25_000]);
        }
    });

    it('finishes trucks left in the yard without repeating the steps they already have', async () => {
        const yard = await createDemoYard();
        const waiting = await bookVisit(
            yard,
            yard.dryDoorId,
            slotAt(IST, -1, '09:00'),
            'CHECKED_IN',
        );
        const docked = await bookVisit(yard, yard.dryDoorId, slotAt(IST, -1, '11:00'), 'AT_DOOR');

        const result = await topUp(yard);

        for (const appointmentId of [waiting, docked]) {
            const events = await prisma.appointmentEvent.findMany({
                where: { appointmentId },
                orderBy: { occurredAt: 'asc' },
            });

            expect(events.map((event) => event.eventType)).toEqual([
                'CONFIRMED',
                'CHECKED_IN',
                'AT_DOOR',
                'COMPLETED',
            ]);
        }
        expect(result?.completed).toBe(2);
    });

    it('books dry and cold-chain visits for the next 7 days inside the slot grid', async () => {
        const yard = await createDemoYard();
        await addOverdueVisits(yard);
        // Holds the first dry door for a whole day; the planner has to work around it.
        const blocked = slotAt(IST, 2, '06:00');
        await prisma.appointment.create({
            data: {
                dockDoorId: yard.dryDoorId,
                carrierOrgId: yard.carrierId,
                startsAt: new Date(blocked),
                endsAt: plusMinutes(new Date(blocked), 16 * 60),
                palletCount: 10,
                loadReference: 'PO-BLOCKED',
            },
        });

        const result = await topUp(yard);

        const upcoming = await prisma.appointment.findMany({
            where: {
                dockDoor: { facilityId: yard.facilityId },
                startsAt: { gt: new Date() },
                loadReference: { not: 'PO-BLOCKED' },
            },
            include: { dockDoor: true, events: true },
        });

        expect(result?.booked).toBe(upcoming.length);

        for (let day = 1; day <= 7; day += 1) {
            const opens = new Date(slotAt(IST, day, '06:00'));
            const closes = new Date(slotAt(IST, day, '22:00'));
            const visits = upcoming.filter((visit) => {
                return visit.startsAt >= opens && visit.startsAt < closes;
            });
            const doorTypes = new Set(visits.map((visit) => visit.dockDoor.doorType));

            expect(visits.length).toBeGreaterThan(BOOKINGS_PER_DAY / 2);
            expect(visits.length).toBeLessThanOrEqual(BOOKINGS_PER_DAY);
            expect(doorTypes).toEqual(new Set(['DRY', 'REEFER']));
            expect(visits.every((visit) => visit.endsAt <= closes)).toBe(true);
        }

        for (const visit of upcoming) {
            expect(visit.status).toBe('CONFIRMED');
            expect(visit.startsAt.getTime() % (30 * 60_000)).toBe(0);
            expect(visit.events.map((event) => event.eventType)).toEqual(['CONFIRMED']);
            expect(visit.events[0]?.actorUserId).toBe(yard.dispatcherId);
        }
    });

    it('changes nothing on a second run and queues no email, webhook or timer', async () => {
        const yard = await createDemoYard(2 * DAY_SECONDS);
        await addOverdueVisits(yard);
        const jobsBefore = await queuedJobs();

        await topUp(yard);
        const afterFirst = await rowCounts(yard);
        const second = await topUp(yard);

        expect(second).toEqual({ completed: 0, booked: 0, proExtended: false });
        expect(await rowCounts(yard)).toEqual(afterFirst);
        expect(await queuedJobs()).toEqual(jobsBefore);
    });

    it('extends Pro by 30 days from its end, only when fewer than 7 days remain', async () => {
        const expiring = await createDemoYard(3 * DAY_SECONDS);
        const healthy = await createDemoYard(20 * DAY_SECONDS);
        const lapsed = await createDemoYard(-60);

        const results = [await topUp(expiring), await topUp(healthy), await topUp(lapsed)];

        const periodsOf = (yard: DemoYard) => {
            return prisma.subscription.findMany({
                where: { organizationId: yard.operatorId },
                orderBy: { periodStart: 'asc' },
            });
        };
        const [current, extension] = await periodsOf(expiring);
        const lapsedPeriods = await periodsOf(lapsed);
        const restarted = lapsedPeriods[1]?.periodStart?.getTime() ?? 0;

        expect(results.map((result) => result?.proExtended)).toEqual([true, false, true]);
        expect(extension?.periodStart).toEqual(current?.periodEnd);
        expect(extension?.periodEnd).toEqual(plusMinutes(current?.periodEnd ?? new Date(), 43_200));
        expect(await periodsOf(healthy)).toHaveLength(1);
        expect(Math.abs(Date.now() - restarted)).toBeLessThan(10_000);
    });

    it('clears the plan, availability and balance caches it made stale', async () => {
        const yard = await createDemoYard(DAY_SECONDS);
        await addOverdueVisits(yard);
        const keys = [
            entitlementsKey(yard.operatorId),
            availabilityKey(yard.facilityId, localDay(IST, 1), 'REEFER'),
            balanceKey(yard.operatorId, yard.carrierId),
        ];

        for (const key of keys) {
            await redis.set(key, 'stale', 'EX', 60);
        }

        await topUp(yard);

        expect(await redis.exists(...keys)).toBe(0);
    });

    it("leaves a real visitor's bookings and closed payment periods alone", async () => {
        const yard = await createDemoYard();
        await bookVisit(yard, yard.dryDoorId, slotAt(IST, -2, '08:00'), 'COMPLETED');
        const visitorCarrier = await createOrganization('CARRIER');
        await memberOf(visitorCarrier, 'CARRIER_DISPATCHER');
        const visitorVisit = await bookVisit(
            yard,
            yard.dryDoorId,
            slotAt(IST, -1, '08:00'),
            'CONFIRMED',
            visitorCarrier,
        );
        const beforePayment = await bookVisit(yard, yard.dryDoorId, slotAt(IST, -1, '10:00'));

        // The carrier has paid since: a charge dated before that would not match its receipt.
        const payment = await prisma.payment.create({
            data: {
                appointmentId: beforePayment,
                amountPaise: 5_000,
                status: 'CAPTURED',
                method: 'UPI',
                gatewayOrderId: gatewayOrderId(),
                gatewayPaymentId: `pay_${newId().slice(-12)}`,
                capturedAt: new Date(),
            },
        });
        await prisma.appointmentEvent.create({
            data: {
                id: newId(),
                appointmentId: beforePayment,
                eventType: 'PAYMENT_CAPTURED',
                paymentId: payment.id,
            },
        });

        const result = await topUp(yard);
        const untouched = await prisma.appointment.count({
            where: { id: { in: [visitorVisit, beforePayment] }, status: 'CONFIRMED' },
        });

        expect(result?.completed).toBe(0);
        expect(untouched).toBe(2);
    });

    it('does nothing outside demo mode or without the seeded facility', async () => {
        const yard = await createDemoYard(DAY_SECONDS);
        await addOverdueVisits(yard);
        const before = await rowCounts(yard);
        const appointmentsBefore = await prisma.appointment.count();

        const outsideDemo = await topUpDemoData({ demoMode: false, bookingCode: yard.code });
        const missing = await topUpDemoData({ demoMode: true, bookingCode: bookingCode() });

        expect(outsideDemo).toBeNull();
        expect(missing).toBeNull();
        expect(await rowCounts(yard)).toEqual(before);
        expect(await prisma.appointment.count()).toBe(appointmentsBefore);
        expect(DEMO_BOOKING_CODE).toBe(SEED_BOOKING_CODE);
    });
});
