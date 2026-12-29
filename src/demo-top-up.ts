import { createHash } from 'node:crypto';

import { env } from './config/env.js';
import type { Prisma } from './generated/prisma/client.js';
import {
    AppointmentEventType,
    AppointmentStatus,
    DoorType,
    UserRole,
} from './generated/prisma/enums.js';
import { prisma } from './infra/db/prisma-client.js';
import { withTx, type Tx } from './infra/db/tx.js';
import { isReservedRecipient } from './infra/mail/mailer.js';
import { computeDepartureCharges } from './modules/appointments/departure-charges.js';
import { invalidateEntitlements } from './modules/billing/entitlements.service.js';
import { PRO_PERIOD_DAYS } from './modules/billing/subscriptions.service.js';
import { invalidateAvailability } from './modules/facilities/availability.service.js';
import { departureJournal } from './modules/ledger/journals.js';
import { invalidateBalance } from './modules/ledger/ledger.service.js';
import {
    addCalendarDays,
    buildSlotGrid,
    localDateOf,
    localDayBounds,
    type OperatingHours,
    type SlotStart,
} from './shared/facility-time.js';
import { newId } from './shared/ids.js';

export interface DemoTopUpOptions {
    demoMode: boolean;
    bookingCode: string;
}

export interface DemoTopUpResult {
    completed: number;
    booked: number;
    proExtended: boolean;
}

interface TopUpTarget {
    id: string;
    organizationId: string;
    dockDoors: { id: string }[];
}

interface TopUpOutcome {
    result: DemoTopUpResult;
    carrierOrgIds: string[];
}

interface DemoFacility extends OperatingHours {
    id: string;
    operatorOrgId: string;
    timezone: string;
    maxSlotsPerBooking: number;
    maxDailyAppointments: number;
    freeMinutes: number;
    detentionBlockPaise: number;
    lumperPalletPaise: number;
    dbNow: Date;
}

interface DemoCarrier {
    orgId: string;
    dispatcherId: string;
    dispatcherEmail: string;
    doorType: DoorType;
}

interface DemoDoor {
    id: string;
    doorType: DoorType;
}

interface OverdueVisit {
    id: string;
    status: AppointmentStatus;
    carrierOrgId: string;
    startsAt: Date;
    endsAt: Date;
    palletCount: number;
    checkedInAt: Date | null;
    atDoorAt: Date | null;
    lastPaymentAt: Date | null;
}

interface VisitTimes {
    checkedInAt: Date;
    atDoorAt: Date;
    departedAt: Date;
}

interface DoorBooking {
    dockDoorId: string;
    startsAt: Date;
    endsAt: Date;
    status: AppointmentStatus;
}

/** Everything a new booking must fit into; `bookings` grows as bookings are planned. */
interface BookingPlan {
    facility: DemoFacility;
    doors: DemoDoor[];
    carriers: DemoCarrier[];
    bookings: DoorBooking[];
    newAppointments: Prisma.AppointmentCreateManyInput[];
    newEvents: Prisma.AppointmentEventCreateManyInput[];
}

interface CompletionRows {
    events: Prisma.AppointmentEventCreateManyInput[];
    ledgerEntries: Prisma.LedgerEntryCreateManyInput[];
}

/** The facility prisma/seed.ts creates; without it there is no demo to keep fresh. */
export const DEMO_BOOKING_CODE = 'BHW1-7KQ2';
export const TOP_UP_DAYS = 7;
export const BOOKINGS_PER_DAY = 14;

const CANDIDATES_PER_DAY = 42;
const MAX_OVERDUE_PER_RUN = 300;
const MIN_LEAD_MINUTES = 60;
const NO_SHOW_ONE_IN = 12;
const PRO_EXTENSION_THRESHOLD_DAYS = 7;
const MINUTE_MS = 60_000;

const addMinutes = (instant: Date, minutes: number): Date => {
    return new Date(instant.getTime() + minutes * MINUTE_MS);
};

const laterOf = (left: Date, right: Date): Date => (left > right ? left : right);

const earlierOf = (left: Date, right: Date): Date => (left < right ? left : right);

/** Same key, same number: a repeated run plans the same bookings and finds them already there. */
const stableInt = (key: string, min: number, max: number): number => {
    const value = createHash('sha256').update(key).digest().readUInt32BE(0);
    return min + (value % (max - min + 1));
};

const pick = <T>(items: readonly T[], key: string): T | undefined => {
    return items.length === 0 ? undefined : items[stableInt(key, 0, items.length - 1)];
};

const loadFacility = async (tx: Tx, facilityId: string): Promise<DemoFacility> => {
    const rows = await tx.$queryRaw<DemoFacility[]>`
        SELECT id,
               organization_id AS "operatorOrgId",
               timezone,
               to_char(opens_at, 'HH24:MI') AS "opensAt",
               to_char(closes_at, 'HH24:MI') AS "closesAt",
               slot_minutes AS "slotMinutes",
               max_slots_per_booking AS "maxSlotsPerBooking",
               max_daily_appointments AS "maxDailyAppointments",
               free_minutes AS "freeMinutes",
               detention_block_paise AS "detentionBlockPaise",
               lumper_pallet_paise AS "lumperPalletPaise",
               now() AS "dbNow"
          FROM facilities
         WHERE id = ${facilityId}::uuid
    `;
    const facility = rows[0];

    if (facility === undefined) {
        throw new Error(`Demo facility ${facilityId} disappeared`);
    }

    return facility;
};

/**
 * Carriers that already book this facility, once per door type they use. Only shared demo logins
 * count (reserved .test addresses), so a real visitor's own carrier is never touched.
 */
const loadDemoCarriers = async (tx: Tx, facilityId: string): Promise<DemoCarrier[]> => {
    const carriers = await tx.$queryRaw<DemoCarrier[]>`
        SELECT DISTINCT ON (d.door_type, u.organization_id)
               u.organization_id AS "orgId",
               u.id AS "dispatcherId",
               u.email AS "dispatcherEmail",
               d.door_type::text AS "doorType"
          FROM dock_doors d
          JOIN appointments a ON a.dock_door_id = d.id
          JOIN users u ON u.organization_id = a.carrier_org_id
         WHERE d.facility_id = ${facilityId}::uuid
           AND u.role = 'CARRIER_DISPATCHER'
         ORDER BY d.door_type, u.organization_id, u.id
    `;

    return carriers.filter((carrier) => isReservedRecipient(carrier.dispatcherEmail));
};

/** Bookings the no-show sweep would take next, plus trucks still in the yard after their slot. */
const findOverdueIds = async (
    tx: Tx,
    facilityId: string,
    carrierOrgIds: string[],
): Promise<string[]> => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT a.id
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE f.id = ${facilityId}::uuid
           AND a.carrier_org_id = ANY(${carrierOrgIds}::uuid[])
           AND ((a.status = 'CONFIRMED'
                 AND a.starts_at + f.grace_minutes * interval '1 minute' <= now())
                OR (a.status IN ('CHECKED_IN', 'AT_DOOR') AND a.ends_at <= now()))
         ORDER BY a.starts_at, a.id
         LIMIT ${MAX_OVERDUE_PER_RUN}::int
    `;

    return rows.map((row) => row.id);
};

const loadOverdueVisits = async (
    tx: Tx,
    operatorOrgId: string,
    appointmentIds: string[],
): Promise<OverdueVisit[]> => {
    return tx.$queryRaw<OverdueVisit[]>`
        WITH last_payments AS (
            SELECT a.carrier_org_id, max(e.occurred_at) AS paid_at
              FROM appointment_events e
              JOIN appointments a ON a.id = e.appointment_id
              JOIN dock_doors d ON d.id = a.dock_door_id
              JOIN facilities f ON f.id = d.facility_id
             WHERE e.event_type = 'PAYMENT_CAPTURED'
               AND f.organization_id = ${operatorOrgId}::uuid
             GROUP BY a.carrier_org_id
        )
        SELECT a.id,
               a.status::text AS status,
               a.carrier_org_id AS "carrierOrgId",
               a.starts_at AS "startsAt",
               a.ends_at AS "endsAt",
               a.pallet_count AS "palletCount",
               arrived.occurred_at AS "checkedInAt",
               docked.occurred_at AS "atDoorAt",
               p.paid_at AS "lastPaymentAt"
          FROM appointments a
          LEFT JOIN last_payments p ON p.carrier_org_id = a.carrier_org_id
          LEFT JOIN appointment_events arrived
                 ON arrived.appointment_id = a.id AND arrived.event_type = 'CHECKED_IN'
          LEFT JOIN appointment_events docked
                 ON docked.appointment_id = a.id AND docked.event_type = 'AT_DOOR'
         WHERE a.id = ANY(${appointmentIds}::uuid[])
           AND a.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR')
         ORDER BY a.starts_at, a.id
    `;
};

/** A visit that fits its slot. Steps a clerk already recorded are kept; none is in the future. */
const planVisit = (visit: OverdueVisit, now: Date): VisitTimes => {
    const plannedArrival = addMinutes(visit.startsAt, -stableInt(`arrive:${visit.id}`, 0, 12));
    const checkedInAt = visit.checkedInAt ?? plannedArrival;

    const plannedDocking = addMinutes(
        laterOf(checkedInAt, visit.startsAt),
        stableInt(`dock:${visit.id}`, 2, 6),
    );
    const atDoorAt = visit.atDoorAt ?? earlierOf(plannedDocking, now);

    const plannedDeparture = addMinutes(visit.endsAt, -stableInt(`depart:${visit.id}`, 1, 8));
    const departedAt = earlierOf(laterOf(plannedDeparture, addMinutes(atDoorAt, 10)), now);

    return { checkedInAt, atDoorAt, departedAt };
};

/** Some booked trucks really do not turn up; the sweep that runs next marks these. */
const isLeftAsNoShow = (visit: OverdueVisit): boolean => {
    return (
        visit.status === AppointmentStatus.CONFIRMED &&
        stableInt(`no-show:${visit.id}`, 1, NO_SHOW_ONE_IN) === 1
    );
};

/** When the visit's charges are dated, or null to leave the booking to the no-show sweep. */
const chargeDate = (visit: OverdueVisit, times: VisitTimes, now: Date): Date | null => {
    if (visit.lastPaymentAt === null || times.departedAt > visit.lastPaymentAt) {
        return times.departedAt;
    }

    // A charge dated before a captured payment would change what that receipt says was settled.
    // A truck already in the yard leaves just after the payment; a booking stays with the sweep.
    if (visit.status === AppointmentStatus.CONFIRMED) {
        return null;
    }

    return earlierOf(addMinutes(visit.lastPaymentAt, 1), now);
};

const addCompletion = (
    rows: CompletionRows,
    facility: DemoFacility,
    clerkId: string,
    visit: OverdueVisit,
    times: VisitTimes,
): void => {
    const charges = computeDepartureCharges({
        startsAt: visit.startsAt,
        checkedInAt: times.checkedInAt,
        departedAt: times.departedAt,
        freeMinutes: facility.freeMinutes,
        detentionBlockPaise: facility.detentionBlockPaise,
        palletCount: visit.palletCount,
        lumperPalletPaise: facility.lumperPalletPaise,
    });
    const shared = { appointmentId: visit.id, actorUserId: clerkId };

    // Each lifecycle event exists once per appointment, so only the missing steps are added.
    if (visit.checkedInAt === null) {
        const eventType = AppointmentEventType.CHECKED_IN;
        rows.events.push({ id: newId(), ...shared, eventType, occurredAt: times.checkedInAt });
    }

    if (visit.atDoorAt === null) {
        const eventType = AppointmentEventType.AT_DOOR;
        rows.events.push({ id: newId(), ...shared, eventType, occurredAt: times.atDoorAt });
    }

    const eventId = newId();
    rows.events.push({
        id: eventId,
        ...shared,
        eventType: AppointmentEventType.COMPLETED,
        occurredAt: times.departedAt,
        details: {
            dwellMinutes: charges.dwellMinutes,
            detentionBlocks: charges.detentionBlocks,
            detentionPaise: charges.detentionPaise,
            lumperPaise: charges.lumperPaise,
        },
    });

    for (const line of departureJournal(charges.lumperPaise, charges.detentionPaise)) {
        if (line.amountPaise > 0) {
            rows.ledgerEntries.push({ id: newId(), eventId, ...line });
        }
    }
};

const completeOverdueVisits = async (
    tx: Tx,
    facility: DemoFacility,
    clerkId: string,
    appointmentIds: string[],
): Promise<number> => {
    const visits = await loadOverdueVisits(tx, facility.operatorOrgId, appointmentIds);
    const rows: CompletionRows = { events: [], ledgerEntries: [] };
    const completedIds: string[] = [];

    for (const visit of visits) {
        if (isLeftAsNoShow(visit)) {
            continue;
        }

        const times = planVisit(visit, facility.dbNow);
        const departedAt = chargeDate(visit, times, facility.dbNow);

        if (departedAt === null) {
            continue;
        }

        addCompletion(rows, facility, clerkId, visit, { ...times, departedAt });
        completedIds.push(visit.id);
    }

    if (completedIds.length === 0) {
        return 0;
    }

    await tx.appointment.updateMany({
        where: { id: { in: completedIds } },
        data: { status: AppointmentStatus.COMPLETED },
    });
    await tx.appointmentEvent.createMany({ data: rows.events });
    await tx.ledgerEntry.createMany({ data: rows.ledgerEntries });

    return completedIds.length;
};

const isDoorFree = (
    bookings: DoorBooking[],
    doorId: string,
    startsAt: Date,
    endsAt: Date,
): boolean => {
    return !bookings.some((booking) => {
        // Same rule as appointments_no_overlap_per_door: a completed visit no longer holds a door.
        return (
            booking.status !== AppointmentStatus.COMPLETED &&
            booking.dockDoorId === doorId &&
            booking.startsAt < endsAt &&
            booking.endsAt > startsAt
        );
    });
};

/** Plans one booking. False when it would start too soon, pass closing time or hit a busy door. */
const addBooking = (
    plan: BookingPlan,
    grid: SlotStart[],
    key: string,
    doorType: DoorType,
): boolean => {
    const { facility, bookings } = plan;
    const doors = plan.doors.filter((candidate) => candidate.doorType === doorType);
    const carriers = plan.carriers.filter((candidate) => candidate.doorType === doorType);
    const door = pick(doors, `door:${key}`);
    const carrier = pick(carriers, `carrier:${key}`);
    const slotCount = stableInt(`slots:${key}`, 1, Math.min(3, facility.maxSlotsPerBooking));
    const firstSlot = stableInt(`start:${key}`, 0, grid.length - 1);
    const slot = grid[firstSlot];

    if (door === undefined || carrier === undefined || slot === undefined) {
        return false;
    }

    const startsAt = new Date(slot.startsAt);
    const endsAt = addMinutes(startsAt, slotCount * facility.slotMinutes);
    const isTooSoon = startsAt < addMinutes(facility.dbNow, MIN_LEAD_MINUTES);
    const isPastClosing = firstSlot + slotCount > grid.length;

    if (isTooSoon || isPastClosing || !isDoorFree(bookings, door.id, startsAt, endsAt)) {
        return false;
    }

    const id = newId();
    plan.newAppointments.push({
        id,
        dockDoorId: door.id,
        carrierOrgId: carrier.orgId,
        startsAt,
        endsAt,
        palletCount: stableInt(`pallets:${key}`, 4, 8 * slotCount),
        loadReference: `PO-${stableInt(`load:${key}`, 4_100_000, 4_899_999)}`,
    });
    plan.newEvents.push({
        id: newId(),
        appointmentId: id,
        eventType: AppointmentEventType.CONFIRMED,
        actorUserId: carrier.dispatcherId,
        occurredAt: addMinutes(facility.dbNow, -stableInt(`booked:${key}`, 5, 600)),
    });
    bookings.push({ dockDoorId: door.id, startsAt, endsAt, status: AppointmentStatus.CONFIRMED });

    return true;
};

/** Fills one local date up to the daily target; a date that already has enough is left alone. */
const fillDay = (plan: BookingPlan, date: string): void => {
    const { facility } = plan;
    const grid = buildSlotGrid(date, facility, facility.timezone);
    const target = Math.min(BOOKINGS_PER_DAY, facility.maxDailyAppointments);
    let booked = 0;

    for (const booking of plan.bookings) {
        if (localDateOf(booking.startsAt, facility.timezone) === date) {
            booked += 1;
        }
    }

    for (let index = 0; index < CANDIDATES_PER_DAY && booked < target; index += 1) {
        const key = `${facility.id}:${date}:${index}`;
        // Every third candidate is cold-chain, so both door types always have traffic.
        const doorType = index % 3 === 0 ? DoorType.REEFER : DoorType.DRY;

        if (addBooking(plan, grid, key, doorType)) {
            booked += 1;
        }
    }
};

const loadBookings = async (
    tx: Tx,
    facilityId: string,
    from: Date,
    to: Date,
): Promise<DoorBooking[]> => {
    return tx.$queryRaw<DoorBooking[]>`
        SELECT a.dock_door_id AS "dockDoorId",
               a.starts_at AS "startsAt",
               a.ends_at AS "endsAt",
               a.status::text AS status
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
         WHERE d.facility_id = ${facilityId}::uuid
           AND a.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR', 'COMPLETED')
           AND a.starts_at < ${to}::timestamptz
           AND a.ends_at > ${from}::timestamptz
    `;
};

const addUpcomingBookings = async (
    tx: Tx,
    facility: DemoFacility,
    carriers: DemoCarrier[],
): Promise<number> => {
    const today = localDateOf(facility.dbNow, facility.timezone);
    const from = localDayBounds(today, facility.timezone).start;
    const to = localDayBounds(addCalendarDays(today, TOP_UP_DAYS), facility.timezone).end;
    const plan: BookingPlan = {
        facility,
        doors: await tx.dockDoor.findMany({
            where: { facilityId: facility.id, isActive: true },
            orderBy: { id: 'asc' },
            select: { id: true, doorType: true },
        }),
        carriers,
        bookings: await loadBookings(tx, facility.id, from, to),
        newAppointments: [],
        newEvents: [],
    };

    for (let dayOffset = 0; dayOffset <= TOP_UP_DAYS; dayOffset += 1) {
        fillDay(plan, addCalendarDays(today, dayOffset));
    }

    await tx.appointment.createMany({ data: plan.newAppointments });
    await tx.appointmentEvent.createMany({ data: plan.newEvents });

    return plan.newAppointments.length;
};

/** Adds a period after the last one instead of editing it, so paid periods stay as they were. */
const extendProPlan = async (tx: Tx, operatorOrgId: string): Promise<boolean> => {
    const inserted = await tx.$executeRaw`
        INSERT INTO subscriptions (id, organization_id, plan, period_start, period_end)
        SELECT ${newId()}::uuid, ${operatorOrgId}::uuid, 'PRO', latest.next_start,
               latest.next_start + ${PRO_PERIOD_DAYS}::int * interval '1 day'
          FROM (SELECT greatest(now(), max(period_end)) AS next_start
                  FROM subscriptions
                 WHERE organization_id = ${operatorOrgId}::uuid) latest
         WHERE latest.next_start < now() + ${PRO_EXTENSION_THRESHOLD_DAYS}::int * interval '1 day'
    `;

    return inserted > 0;
};

const writeTopUp = async (target: TopUpTarget): Promise<TopUpOutcome> => {
    const operatorOrgId = target.organizationId;

    return withTx(async (tx, lock) => {
        // The operator row serializes plan changes, the facility and door rows every booking and
        // door move, so the free-door checks below cannot go stale before COMMIT.
        await lock('organizations', [operatorOrgId]);
        await lock('facilities', [target.id]);
        const doorIds = target.dockDoors.map((door) => door.id);
        await lock('dock_doors', doorIds);

        const facility = await loadFacility(tx, target.id);
        const carriers = await loadDemoCarriers(tx, target.id);
        const carrierOrgIds = [...new Set(carriers.map((carrier) => carrier.orgId))];
        const clerk = await tx.user.findFirst({
            where: { organizationId: operatorOrgId, role: UserRole.GATE_CLERK },
            orderBy: { id: 'asc' },
            select: { id: true },
        });
        let completed = 0;

        if (clerk !== null) {
            const overdueIds = await findOverdueIds(tx, target.id, carrierOrgIds);
            await lock('appointments', overdueIds);
            completed = await completeOverdueVisits(tx, facility, clerk.id, overdueIds);
        }

        const booked = await addUpcomingBookings(tx, facility, carriers);
        const proExtended = await extendProPlan(tx, operatorOrgId);

        return { result: { completed, booked, proExtended }, carrierOrgIds };
    });
};

/**
 * Keeps the public demo usable: completes most overdue bookings, books the coming week and keeps
 * the demo operator on Pro. Returns null, having changed nothing, outside demo mode or when the
 * seeded facility does not exist. Queues no email, webhook or timer for the rows it writes.
 */
export const topUpDemoData = async (
    options: DemoTopUpOptions = { demoMode: env.DEMO_MODE, bookingCode: DEMO_BOOKING_CODE },
): Promise<DemoTopUpResult | null> => {
    if (!options.demoMode) {
        return null;
    }

    const target = await prisma.facility.findUnique({
        where: { bookingCode: options.bookingCode },
        select: {
            id: true,
            organizationId: true,
            dockDoors: { select: { id: true } },
        },
    });

    if (target === null) {
        return null;
    }

    const { result, carrierOrgIds } = await writeTopUp(target);
    const operatorOrgId = target.organizationId;

    // After COMMIT only: an earlier delete could let a reader cache the old rows again.
    await invalidateEntitlements(operatorOrgId);
    await invalidateAvailability(target.id);

    for (const carrierOrgId of carrierOrgIds) {
        await invalidateBalance(operatorOrgId, carrierOrgId);
    }

    return result;
};
