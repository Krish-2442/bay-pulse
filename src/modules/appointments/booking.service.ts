import {
    AppointmentEventType,
    AppointmentStatus,
    OrgStatus,
    OrgType,
    UserRole,
    type DoorType,
} from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { withTx, type LockRows, type Tx } from '../../infra/db/tx.js';
import { AppError } from '../../shared/app-error.js';
import { localDateOf, localDayBounds } from '../../shared/facility-time.js';
import { newId } from '../../shared/ids.js';
import {
    FREE_PLAN_ACTIVE_DOOR_LIMIT,
    getEntitlements,
    type PlanTier,
} from '../billing/entitlements.service.js';
import { queueLatestGatePass } from '../documents/documents.service.js';
import { invalidateAvailabilityDays } from '../facilities/availability.service.js';
import { findOperatorOrgId } from '../facilities/facilities.service.js';
import { assertTenantAccess } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import { lateCancelFeeJournal, postJournal } from '../ledger/journals.js';
import { invalidateBalance } from '../ledger/ledger.service.js';
import { announceAppointmentChange, announceAvailabilityDays } from '../stream/stream-events.js';
import type { AppointmentChangeType } from '../stream/stream.validation.js';
import { onBookingConfirmed, onCheckedIn, onLateCancelFee } from './appointment-jobs.js';
import {
    assertAppointmentAccess,
    findAppointmentRow,
    toAppointment,
} from './appointments.service.js';
import type {
    Appointment,
    CancelBody,
    CreateAppointmentBody,
    CreateWalkInBody,
    RescheduleBody,
} from './appointments.validation.js';
import {
    assertBookingNotice,
    assertWithinHorizon,
    currentSlotStart,
    isInsideLateCancelWindow,
    isPastGracePeriod,
    resolveSlotRange,
    type SlotPolicy,
    type SlotRange,
} from './booking-rules.js';
import { assertCanCancel, assertCanReschedule, invalidState } from './state-machine.js';

/** Facility settings read while its row is locked, together with the database clock. */
interface LockedFacility extends SlotPolicy {
    id: string;
    maxDailyAppointments: number;
    lateCancelWindowMinutes: number;
    isOldest: boolean;
    dbNow: Date;
}

/** The operator's plan decides the booking horizon and which doors take bookings. */
interface OperatorPlan {
    operatorOrgId: string;
    plan: PlanTier;
    horizonDays: number;
}

interface NewAppointment {
    dockDoorId: string;
    carrierOrgId: string;
    range: SlotRange;
    palletCount: number;
    loadReference: string;
    isWalkIn: boolean;
}

/** State a cancellation decides on, read after the appointment row is locked. */
interface CancelState {
    status: AppointmentStatus;
    startsAt: Date;
    timezone: string;
    graceMinutes: number;
    lateCancelWindowMinutes: number;
    lateCancelFeePaise: number;
    dbNow: Date;
}

/** A committed change and the facility-local dates whose cached grids it made stale. */
interface BookingChange {
    appointment: Appointment;
    staleDates: string[];
}

/** A committed cancellation and the late-cancel fee it posted (0 when none). */
interface CancelChange extends BookingChange {
    feePaise: number;
}

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

const slotUnavailable = (): AppError => {
    return new AppError('SLOT_UNAVAILABLE', 'No door of this type is free for that slot', 409);
};

// Runs before the transaction: entitlements may come from Redis, and the transaction body must
// stay free of outside calls because withTx re-runs it after a deadlock.
const loadOperatorPlan = async (facilityId: string): Promise<OperatorPlan> => {
    const operatorOrgId = await findOperatorOrgId(facilityId);

    if (operatorOrgId === null) {
        throw notFound();
    }

    const operator = await getEntitlements(operatorOrgId);

    // A suspended operator's facility looks exactly like an unknown one.
    if (operator === null || operator.status === OrgStatus.SUSPENDED) {
        throw notFound();
    }

    return { operatorOrgId, plan: operator.plan, horizonDays: operator.limits.bookingHorizonDays };
};

const lockFacility = async (
    tx: Tx,
    lock: LockRows,
    facilityId: string,
): Promise<LockedFacility> => {
    // Lock order tier 2: every booking, walk-in and reschedule at this facility queues here, so
    // the daily-cap count and the free-door search below see every booking committed before us.
    await lock('facilities', [facilityId]);

    const rows = await tx.$queryRaw<LockedFacility[]>`
        SELECT f.id,
               f.timezone,
               to_char(f.opens_at, 'HH24:MI') AS "opensAt",
               to_char(f.closes_at, 'HH24:MI') AS "closesAt",
               f.slot_minutes AS "slotMinutes",
               f.max_slots_per_booking AS "maxSlotsPerBooking",
               f.max_daily_appointments AS "maxDailyAppointments",
               f.late_cancel_window_minutes AS "lateCancelWindowMinutes",
               f.id = (SELECT oldest.id
                         FROM facilities oldest
                        WHERE oldest.organization_id = f.organization_id
                        ORDER BY oldest.created_at, oldest.id
                        LIMIT 1) AS "isOldest",
               now() AS "dbNow"
          FROM facilities f
         WHERE f.id = ${facilityId}::uuid
    `;
    const facility = rows[0];

    if (facility === undefined) {
        throw notFound();
    }

    return facility;
};

const assertDailyCapacity = async (
    tx: Tx,
    facility: LockedFacility,
    localDate: string,
    ignoreAppointmentId: string | null,
): Promise<void> => {
    const day = localDayBounds(localDate, facility.timezone);

    // Correct only under the facility lock: in READ COMMITTED this statement takes a fresh
    // snapshot, so a booking that committed while we waited for the lock is counted.
    const rows = await tx.$queryRaw<{ booked: number }[]>`
        SELECT count(*)::int AS booked
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
         WHERE d.facility_id = ${facility.id}::uuid
           AND a.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR', 'COMPLETED')
           AND a.starts_at >= ${day.start}::timestamptz
           AND a.starts_at < ${day.end}::timestamptz
           AND (${ignoreAppointmentId}::uuid IS NULL OR a.id <> ${ignoreAppointmentId}::uuid)
    `;
    const booked = rows[0]?.booked ?? 0;

    if (booked >= facility.maxDailyAppointments) {
        const message = `The facility is fully booked on ${localDate}`;
        const details = { date: localDate, limit: facility.maxDailyAppointments };

        throw new AppError('DAILY_CAP_REACHED', message, 409, details);
    }
};

/** First free active door of the type, oldest door first (UUIDv7 ids sort by creation time). */
const findFreeDoor = async (
    tx: Tx,
    facility: LockedFacility,
    plan: PlanTier,
    doorType: DoorType,
    range: SlotRange,
    ignoreAppointmentId: string | null,
): Promise<string | null> => {
    // Free plan: only the oldest facility, and only its first 4 active doors, take bookings.
    if (plan === 'FREE' && !facility.isOldest) {
        return null;
    }

    // LIMIT NULL means no limit, which is the Pro case.
    const doorLimit = plan === 'FREE' ? FREE_PLAN_ACTIVE_DOOR_LIMIT : null;
    const rows = await tx.$queryRaw<{ id: string }[]>`
        WITH bookable AS (
            SELECT id, door_type
              FROM dock_doors
             WHERE facility_id = ${facility.id}::uuid
               AND is_active
             ORDER BY id
             LIMIT ${doorLimit}::int
        )
        SELECT b.id
          FROM bookable b
         WHERE b.door_type = ${doorType}::door_type
           AND NOT EXISTS (
               SELECT 1
                 FROM appointments a
                WHERE a.dock_door_id = b.id
                  AND a.status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR')
                  AND (${ignoreAppointmentId}::uuid IS NULL OR a.id <> ${ignoreAppointmentId}::uuid)
                  AND tstzrange(a.starts_at, a.ends_at, '[)')
                      && tstzrange(${range.startsAt}::timestamptz, ${range.endsAt}::timestamptz, '[)')
           )
         ORDER BY b.id
         LIMIT 1
    `;

    return rows[0]?.id ?? null;
};

const loadAppointment = async (tx: Tx, id: string): Promise<Appointment> => {
    const row = await findAppointmentRow(tx, id);

    if (row === null) {
        throw notFound();
    }

    return toAppointment(row);
};

const insertAppointment = async (
    tx: Tx,
    input: NewAppointment,
    actorUserId: string,
    eventTypes: AppointmentEventType[],
): Promise<Appointment> => {
    // appointments_no_overlap_per_door is the final guard: an overlap that slipped past the
    // search fails right here with 23P01, which the error handler answers as 409 SLOT_UNAVAILABLE.
    const created = await tx.appointment.create({
        data: {
            dockDoorId: input.dockDoorId,
            carrierOrgId: input.carrierOrgId,
            startsAt: input.range.startsAt,
            endsAt: input.range.endsAt,
            palletCount: input.palletCount,
            loadReference: input.loadReference,
            status: input.isWalkIn ? AppointmentStatus.CHECKED_IN : AppointmentStatus.CONFIRMED,
            isWalkIn: input.isWalkIn,
        },
        select: { id: true },
    });

    // newId() is monotonic within a process, so the audit trail sorts in the order written.
    await tx.appointmentEvent.createMany({
        data: eventTypes.map((eventType) => ({
            id: newId(),
            appointmentId: created.id,
            eventType,
            actorUserId,
        })),
    });

    return loadAppointment(tx, created.id);
};

// Post-commit only: deleting earlier lets a concurrent reader re-cache the old grid.
const invalidateStaleGrids = async (change: BookingChange): Promise<void> => {
    const { facilityId, doorType } = change.appointment;

    await invalidateAvailabilityDays(facilityId, change.staleDates, doorType);
};

// After every cache delete (rule 5.4): a client that refetches on this event reads fresh rows.
const announceBookingChange = async (
    change: BookingChange,
    type: AppointmentChangeType,
): Promise<void> => {
    const { id, facilityId, doorType } = change.appointment;

    await announceAvailabilityDays(facilityId, change.staleDates, doorType);
    await announceAppointmentChange(type, id);
};

/** A carrier books the first free door of a type; the slot must come from the facility grid. */
export const bookAppointment = async (
    actorUserId: string,
    carrierOrgId: string,
    facilityId: string,
    body: CreateAppointmentBody,
): Promise<Appointment> => {
    const operator = await loadOperatorPlan(facilityId);
    const requestedStart = new Date(body.startsAt);

    const change = await withTx(async (tx, lock): Promise<BookingChange> => {
        const facility = await lockFacility(tx, lock, facilityId);
        const today = localDateOf(facility.dbNow, facility.timezone);
        const range = resolveSlotRange(facility, requestedStart, body.slotCount);

        assertWithinHorizon(range.localDate, today, operator.horizonDays);
        assertBookingNotice(range.startsAt, facility.dbNow);
        await assertDailyCapacity(tx, facility, range.localDate, null);

        const doorId = await findFreeDoor(tx, facility, operator.plan, body.doorType, range, null);

        if (doorId === null) {
            throw slotUnavailable();
        }

        // Tier 3: holds the chosen door against a concurrent door move until COMMIT.
        await lock('dock_doors', [doorId]);

        const newAppointment: NewAppointment = {
            dockDoorId: doorId,
            carrierOrgId,
            range,
            palletCount: body.palletCount,
            loadReference: body.loadReference,
            isWalkIn: false,
        };
        const appointment = await insertAppointment(tx, newAppointment, actorUserId, [
            AppointmentEventType.CONFIRMED,
        ]);

        return { appointment, staleDates: [range.localDate] };
    });

    await invalidateStaleGrids(change);
    await announceBookingChange(change, 'appointment.created');
    await onBookingConfirmed(change.appointment.id);
    await queueLatestGatePass(change.appointment.id);

    return change.appointment;
};

const assertActiveCarrier = async (carrierOrgId: string): Promise<void> => {
    const carrier = await prisma.organization.findUnique({
        where: { id: carrierOrgId },
        select: { type: true, status: true },
    });

    if (carrier === null) {
        throw notFound();
    }

    if (carrier.type !== OrgType.CARRIER || carrier.status !== OrgStatus.ACTIVE) {
        throw notFound();
    }
};

/** Gate staff book and check in a truck that arrived without an appointment (rule 5.9). */
export const createWalkIn = async (
    auth: AccessClaims,
    facilityId: string,
    body: CreateWalkInBody,
): Promise<Appointment> => {
    const operator = await loadOperatorPlan(facilityId);

    // Checked before any lock, so another operator's staff never hold this facility row.
    assertTenantAccess(auth, [operator.operatorOrgId], 'write');
    await assertActiveCarrier(body.carrierOrgId);

    const change = await withTx(async (tx, lock): Promise<BookingChange> => {
        const facility = await lockFacility(tx, lock, facilityId);
        const startsAt = currentSlotStart(facility, facility.dbNow);

        if (startsAt === null) {
            throw new AppError('OUTSIDE_OPERATING_HOURS', 'The facility is closed right now', 422);
        }

        // Starts at the current slot boundary; resolveSlotRange rejects a run past closing time.
        const range = resolveSlotRange(facility, startsAt, body.slotCount);
        await assertDailyCapacity(tx, facility, range.localDate, null);

        const doorId = await findFreeDoor(tx, facility, operator.plan, body.doorType, range, null);

        if (doorId === null) {
            throw slotUnavailable();
        }

        await lock('dock_doors', [doorId]);

        const newAppointment: NewAppointment = {
            dockDoorId: doorId,
            carrierOrgId: body.carrierOrgId,
            range,
            palletCount: body.palletCount,
            loadReference: body.loadReference,
            isWalkIn: true,
        };
        const appointment = await insertAppointment(tx, newAppointment, auth.userId, [
            AppointmentEventType.CONFIRMED,
            AppointmentEventType.CHECKED_IN,
        ]);

        return { appointment, staleDates: [range.localDate] };
    });

    await invalidateStaleGrids(change);
    await announceBookingChange(change, 'appointment.created');
    // A walk-in is checked in on arrival, so its free-time clock is already running.
    await onCheckedIn(change.appointment.id);
    await queueLatestGatePass(change.appointment.id);

    return change.appointment;
};

/** Moves a confirmed booking to a new slot before the late-cancel window opens (rule 5.10). */
export const rescheduleAppointment = async (
    auth: AccessClaims,
    appointmentId: string,
    body: RescheduleBody,
): Promise<Appointment> => {
    const current = await findAppointmentRow(prisma, appointmentId);

    if (current === null) {
        throw notFound();
    }

    assertAppointmentAccess(auth, current, 'write');
    const operator = await loadOperatorPlan(current.facilityId);
    const requestedStart = new Date(body.startsAt);

    const change = await withTx(async (tx, lock): Promise<BookingChange> => {
        const facility = await lockFacility(tx, lock, current.facilityId);

        // Re-read under the facility lock: no other reschedule can change it while we hold it.
        const before = await findAppointmentRow(tx, appointmentId);

        if (before === null) {
            throw notFound();
        }

        assertCanReschedule(before.status);

        const windowMinutes = facility.lateCancelWindowMinutes;

        if (isInsideLateCancelWindow(before.startsAt, facility.dbNow, windowMinutes)) {
            const message = 'The late-cancel window has opened; this booking can no longer move';
            const details = { lateCancelWindowMinutes: windowMinutes };
            throw new AppError('INSIDE_LATE_CANCEL_WINDOW', message, 422, details);
        }

        const today = localDateOf(facility.dbNow, facility.timezone);
        const range = resolveSlotRange(facility, requestedStart, body.slotCount);

        assertWithinHorizon(range.localDate, today, operator.horizonDays);
        assertBookingNotice(range.startsAt, facility.dbNow);
        await assertDailyCapacity(tx, facility, range.localDate, appointmentId);

        const doorId = await findFreeDoor(
            tx,
            facility,
            operator.plan,
            before.doorType,
            range,
            appointmentId,
        );

        if (doorId === null) {
            throw slotUnavailable();
        }

        // Old and new door in ONE call: lock() sorts by id, so two reschedules crossing the same
        // two doors in opposite directions take the locks in the same order and cannot deadlock.
        await lock('dock_doors', [before.dockDoorId, doorId]);

        // Tier 4, after the doors. Zero rows means a check-in or cancel committed meanwhile.
        const updated = await tx.appointment.updateMany({
            where: { id: appointmentId, status: AppointmentStatus.CONFIRMED },
            data: { dockDoorId: doorId, startsAt: range.startsAt, endsAt: range.endsAt },
        });

        if (updated.count === 0) {
            const latest = await findAppointmentRow(tx, appointmentId);
            throw invalidState(latest?.status ?? before.status);
        }

        const details = {
            from: { startsAt: before.startsAt.toISOString(), dockDoorId: before.dockDoorId },
            to: { startsAt: range.startsAt.toISOString(), dockDoorId: doorId },
        };

        await tx.appointmentEvent.create({
            data: {
                id: newId(),
                appointmentId,
                eventType: AppointmentEventType.RESCHEDULED,
                actorUserId: auth.userId,
                details,
            },
        });

        const appointment = await loadAppointment(tx, appointmentId);
        const previousDate = localDateOf(before.startsAt, facility.timezone);

        return { appointment, staleDates: [previousDate, range.localDate] };
    });

    await invalidateStaleGrids(change);
    await announceBookingChange(change, 'appointment.rescheduled');
    // New start, new timer ids; the old timers find a different start when they fire and skip.
    await onBookingConfirmed(change.appointment.id);
    // The RESCHEDULED event issues a new pass version under a new key; the old PDF is never served.
    await queueLatestGatePass(change.appointment.id);

    return change.appointment;
};

const loadCancelState = async (tx: Tx, appointmentId: string): Promise<CancelState> => {
    const rows = await tx.$queryRaw<CancelState[]>`
        SELECT a.status::text AS status,
               a.starts_at AS "startsAt",
               f.timezone,
               f.grace_minutes AS "graceMinutes",
               f.late_cancel_window_minutes AS "lateCancelWindowMinutes",
               f.late_cancel_fee_paise AS "lateCancelFeePaise",
               now() AS "dbNow"
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE a.id = ${appointmentId}::uuid
    `;
    const state = rows[0];

    if (state === undefined) {
        throw notFound();
    }

    return state;
};

/** Carrier cancels inside the window pay the late-cancel fee; operator cancels never do. */
export const cancelAppointment = async (
    auth: AccessClaims,
    appointmentId: string,
    body: CancelBody,
): Promise<Appointment> => {
    const current = await findAppointmentRow(prisma, appointmentId);

    if (current === null) {
        throw notFound();
    }

    // Checked before the lock, so another tenant's request never holds this row.
    assertAppointmentAccess(auth, current, 'write');

    const change = await withTx(async (tx, lock): Promise<CancelChange> => {
        // A status change touches no facility or door row, so it locks only tier 4.
        await lock('appointments', [appointmentId]);

        const before = await loadCancelState(tx, appointmentId);
        const byCarrier = auth.role === UserRole.CARRIER_DISPATCHER;
        assertCanCancel(before.status, auth.role);

        // After the grace period the truck is a no-show; cancelling now would swap the no-show
        // fee for the smaller late-cancel fee.
        if (byCarrier && isPastGracePeriod(before.startsAt, before.dbNow, before.graceMinutes)) {
            throw invalidState(before.status, 'GRACE_PERIOD_ENDED');
        }

        const insideWindow = isInsideLateCancelWindow(
            before.startsAt,
            before.dbNow,
            before.lateCancelWindowMinutes,
        );
        const feePaise = byCarrier && insideWindow ? before.lateCancelFeePaise : 0;

        await tx.appointment.update({
            where: { id: appointmentId },
            data: { status: AppointmentStatus.CANCELLED },
            select: { id: true },
        });

        const event = await tx.appointmentEvent.create({
            data: {
                id: newId(),
                appointmentId,
                eventType: AppointmentEventType.CANCELLED,
                actorUserId: auth.userId,
                details: { reason: body.reason ?? null, lateCancelFeePaise: feePaise },
            },
            select: { id: true },
        });

        // Same transaction as the status change: the fee exists if and only if the cancel does.
        await postJournal(tx, event.id, lateCancelFeeJournal(feePaise));

        const appointment = await loadAppointment(tx, appointmentId);
        const staleDates = [localDateOf(before.startsAt, before.timezone)];

        return { appointment, staleDates, feePaise };
    });

    await invalidateStaleGrids(change);

    // After commit, like the grid: an earlier delete could let a reader re-cache the old sum.
    if (change.feePaise > 0) {
        await invalidateBalance(current.operatorOrgId, current.carrierOrgId);
    }

    await announceBookingChange(change, 'appointment.status_changed');

    if (change.feePaise > 0) {
        await onLateCancelFee(appointmentId, change.feePaise);
    }

    return change.appointment;
};
