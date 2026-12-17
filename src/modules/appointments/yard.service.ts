import type { Prisma } from '../../generated/prisma/client.js';
import {
    AppointmentEventType,
    AppointmentStatus,
    EntryDirection,
    type DoorType,
} from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { withTx, type LockRows, type Tx } from '../../infra/db/tx.js';
import { AppError } from '../../shared/app-error.js';
import { localDateOf } from '../../shared/facility-time.js';
import { newId } from '../../shared/ids.js';
import { invalidateAvailabilityDays } from '../facilities/availability.service.js';
import { queueLatestGatePass } from '../documents/documents.service.js';
import { assertTenantAccess } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import {
    departureJournal,
    noShowFeeJournal,
    postJournal,
    reversalOf,
    type JournalLine,
} from '../ledger/journals.js';
import { invalidateBalance } from '../ledger/ledger.service.js';
import { announceAppointmentChange, announceAvailabilityDays } from '../stream/stream-events.js';
import type { AppointmentChangeType } from '../stream/stream.validation.js';
import { onCheckedIn, onDeparture } from './appointment-jobs.js';
import { findAppointmentRow, toAppointment, type AppointmentRow } from './appointments.service.js';
import type {
    Appointment,
    Departure,
    MoveBody,
    UpdatePalletsBody,
    WaiveFeeBody,
} from './appointments.validation.js';
import { assertCheckInOnTime, isPastGracePeriod } from './booking-rules.js';
import { computeDepartureCharges } from './departure-charges.js';
import { assertOpen, assertTransition, invalidState } from './state-machine.js';

/** Everything a yard step decides on, read after the appointment row is locked. */
interface YardState {
    status: AppointmentStatus;
    dockDoorId: string;
    facilityId: string;
    doorType: DoorType;
    operatorOrgId: string;
    carrierOrgId: string;
    timezone: string;
    startsAt: Date;
    palletCount: number;
    graceMinutes: number;
    freeMinutes: number;
    detentionBlockPaise: number;
    lumperPalletPaise: number;
    noShowFeePaise: number;
    checkedInAt: Date | null;
    dbNow: Date;
}

/** A committed yard step, which caches it made stale, and the live event it announces. */
interface YardOutcome<T> {
    value: T;
    state: YardState;
    gridChanged: boolean;
    moneyMoved: boolean;
    change: AppointmentChangeType | null;
}

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

const doorRejected = (reason: string, message: string): AppError => {
    return new AppError('INVALID_STATE', message, 409, { reason });
};

/** Unlocked read before the transaction: another operator's staff never hold this row. */
const findOperatorAppointment = async (
    auth: AccessClaims,
    appointmentId: string,
): Promise<AppointmentRow> => {
    const row = await findAppointmentRow(prisma, appointmentId);

    if (row === null) {
        throw notFound();
    }

    // Yard work belongs to the facility's operator only; the carrier is never a yard actor.
    assertTenantAccess(auth, [row.operatorOrgId], 'write');

    return row;
};

const lockYardState = async (tx: Tx, lock: LockRows, appointmentId: string): Promise<YardState> => {
    // Tier 4: every status change on one appointment queues here.
    await lock('appointments', [appointmentId]);

    // now() is this transaction's start time, so every time guard below uses one DB clock.
    const rows = await tx.$queryRaw<YardState[]>`
        SELECT a.status::text AS status,
               a.dock_door_id AS "dockDoorId",
               d.facility_id AS "facilityId",
               d.door_type::text AS "doorType",
               f.organization_id AS "operatorOrgId",
               a.carrier_org_id AS "carrierOrgId",
               f.timezone,
               a.starts_at AS "startsAt",
               a.pallet_count AS "palletCount",
               f.grace_minutes AS "graceMinutes",
               f.free_minutes AS "freeMinutes",
               f.detention_block_paise AS "detentionBlockPaise",
               f.lumper_pallet_paise AS "lumperPalletPaise",
               f.no_show_fee_paise AS "noShowFeePaise",
               ci.occurred_at AS "checkedInAt",
               now() AS "dbNow"
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          LEFT JOIN appointment_events ci
                 ON ci.appointment_id = a.id AND ci.event_type = 'CHECKED_IN'
         WHERE a.id = ${appointmentId}::uuid
    `;
    const state = rows[0];

    if (state === undefined) {
        throw notFound();
    }

    return state;
};

/** Guarded transition: zero rows means another transaction changed the status first. */
const moveStatus = async (
    tx: Tx,
    appointmentId: string,
    from: AppointmentStatus,
    to: AppointmentStatus,
): Promise<void> => {
    const updated = await tx.appointment.updateMany({
        where: { id: appointmentId, status: from },
        data: { status: to },
    });

    if (updated.count === 0) {
        const latest = await tx.appointment.findUnique({
            where: { id: appointmentId },
            select: { status: true },
        });
        throw invalidState(latest?.status ?? from);
    }
};

const recordEvent = async (
    tx: Tx,
    appointmentId: string,
    eventType: AppointmentEventType,
    actorUserId: string | null,
    details?: Prisma.InputJsonValue,
): Promise<string> => {
    // newId() is monotonic within the process, so the audit trail sorts in the order written.
    const event = await tx.appointmentEvent.create({
        data: { id: newId(), appointmentId, eventType, actorUserId, details },
        select: { id: true },
    });

    return event.id;
};

const loadAppointment = async (tx: Tx, appointmentId: string): Promise<Appointment> => {
    const row = await findAppointmentRow(tx, appointmentId);

    if (row === null) {
        throw notFound();
    }

    return toAppointment(row);
};

// Post-commit only, in the locked order: cache deletes come first, so no reader can re-cache
// the state from before the commit, then live events, so a client refetching on one reads fresh.
const afterCommit = async <T>(appointmentId: string, outcome: YardOutcome<T>): Promise<T> => {
    const { state } = outcome;
    const date = localDateOf(state.startsAt, state.timezone);

    if (outcome.gridChanged) {
        await invalidateAvailabilityDays(state.facilityId, [date], state.doorType);
    }

    if (outcome.moneyMoved) {
        await invalidateBalance(state.operatorOrgId, state.carrierOrgId);
    }

    if (outcome.gridChanged) {
        await announceAvailabilityDays(state.facilityId, [date], state.doorType);
    }

    if (outcome.change !== null) {
        await announceAppointmentChange(outcome.change, appointmentId);
    }

    return outcome.value;
};

/** Truck at the gate: CONFIRMED to CHECKED_IN, open until the end of the grace period. */
export const checkIn = async (auth: AccessClaims, appointmentId: string): Promise<Appointment> => {
    await findOperatorAppointment(auth, appointmentId);

    const outcome = await withTx(async (tx, lock): Promise<YardOutcome<Appointment>> => {
        const state = await lockYardState(tx, lock, appointmentId);

        // Status first: a truck already written off as a no-show gets INVALID_STATE, not GRACE.
        assertTransition(state.status, AppointmentStatus.CHECKED_IN);
        assertCheckInOnTime(state.startsAt, state.dbNow, state.graceMinutes);

        await moveStatus(tx, appointmentId, state.status, AppointmentStatus.CHECKED_IN);
        await recordEvent(tx, appointmentId, AppointmentEventType.CHECKED_IN, auth.userId);

        const value = await loadAppointment(tx, appointmentId);
        const change = 'appointment.status_changed';
        return { value, state, gridChanged: false, moneyMoved: false, change };
    });

    const appointment = await afterCommit(appointmentId, outcome);
    await onCheckedIn(appointmentId);

    return appointment;
};

/** Truck docked: CHECKED_IN to AT_DOOR. */
export const markAtDoor = async (
    auth: AccessClaims,
    appointmentId: string,
): Promise<Appointment> => {
    await findOperatorAppointment(auth, appointmentId);

    const outcome = await withTx(async (tx, lock): Promise<YardOutcome<Appointment>> => {
        const state = await lockYardState(tx, lock, appointmentId);
        assertTransition(state.status, AppointmentStatus.AT_DOOR);

        // one_truck_at_each_door is the guard: an overstaying truck still AT_DOOR here fails
        // this UPDATE with 23505, which the error handler answers as 409 DOOR_OCCUPIED.
        await moveStatus(tx, appointmentId, state.status, AppointmentStatus.AT_DOOR);
        await recordEvent(tx, appointmentId, AppointmentEventType.AT_DOOR, auth.userId);

        const value = await loadAppointment(tx, appointmentId);
        const change = 'appointment.status_changed';
        return { value, state, gridChanged: false, moneyMoved: false, change };
    });

    return afterCommit(appointmentId, outcome);
};

/**
 * Truck departed: AT_DOOR to COMPLETED. The lumper and detention charges are computed from the
 * DB clock and posted as one netting journal on the COMPLETED event, in the same transaction.
 */
export const completeAppointment = async (
    auth: AccessClaims,
    appointmentId: string,
): Promise<Departure> => {
    await findOperatorAppointment(auth, appointmentId);

    const outcome = await withTx(async (tx, lock): Promise<YardOutcome<Departure>> => {
        const state = await lockYardState(tx, lock, appointmentId);
        assertTransition(state.status, AppointmentStatus.COMPLETED);

        if (state.checkedInAt === null) {
            throw new Error(`Appointment ${appointmentId} is AT_DOOR without a CHECKED_IN event`);
        }

        // departedAt = now() = the COMPLETED event's occurred_at, so the audit trail and the
        // charges can never disagree about when the truck left.
        const charges = computeDepartureCharges({
            startsAt: state.startsAt,
            checkedInAt: state.checkedInAt,
            departedAt: state.dbNow,
            freeMinutes: state.freeMinutes,
            detentionBlockPaise: state.detentionBlockPaise,
            palletCount: state.palletCount,
            lumperPalletPaise: state.lumperPalletPaise,
        });

        await moveStatus(tx, appointmentId, state.status, AppointmentStatus.COMPLETED);

        const eventId = await recordEvent(
            tx,
            appointmentId,
            AppointmentEventType.COMPLETED,
            auth.userId,
            {
                dwellMinutes: charges.dwellMinutes,
                detentionBlocks: charges.detentionBlocks,
                detentionPaise: charges.detentionPaise,
                lumperPaise: charges.lumperPaise,
            },
        );
        const journal = departureJournal(charges.lumperPaise, charges.detentionPaise);
        await postJournal(tx, eventId, journal);

        const value: Departure = {
            appointment: await loadAppointment(tx, appointmentId),
            dwellMinutes: charges.dwellMinutes,
            detentionBlocks: charges.detentionBlocks,
            detentionPaise: charges.detentionPaise,
            lumperPaise: charges.lumperPaise,
        };
        const moneyMoved = charges.lumperPaise + charges.detentionPaise > 0;

        const change = 'appointment.status_changed';

        // A truck leaving early frees the rest of its slot, so the cached grid is stale too.
        return { value, state, gridChanged: true, moneyMoved, change };
    });

    const departure = await afterCommit(appointmentId, outcome);
    await onDeparture(appointmentId, departure, outcome.state.dbNow);

    return departure;
};

/** Reassigns an open appointment to another active door of the same type and facility. */
export const moveToDoor = async (
    auth: AccessClaims,
    appointmentId: string,
    body: MoveBody,
): Promise<Appointment> => {
    const current = await findOperatorAppointment(auth, appointmentId);

    // A door never changes facility, so this unlocked read is safe and keeps other tenants'
    // door rows out of our locks.
    const target = await prisma.dockDoor.findUnique({
        where: { id: body.dockDoorId },
        select: { facilityId: true },
    });

    if (target === null || target.facilityId !== current.facilityId) {
        throw notFound();
    }

    if (body.dockDoorId === current.dockDoorId) {
        throw doorRejected('SAME_DOOR', 'The appointment is already at that door');
    }

    const outcome = await withTx(async (tx, lock): Promise<YardOutcome<Appointment>> => {
        // Tier 3 before tier 4: both doors in one call (sorted by id), then the appointment.
        await lock('dock_doors', [current.dockDoorId, body.dockDoorId]);

        const door = await tx.dockDoor.findUnique({
            where: { id: body.dockDoorId },
            select: { doorType: true, isActive: true },
        });
        const state = await lockYardState(tx, lock, appointmentId);
        assertOpen(state.status);

        // We locked the door read before the transaction; a move that committed meanwhile
        // means that lock protects the wrong door, so the caller must reload.
        if (state.dockDoorId !== current.dockDoorId) {
            throw invalidState(state.status, 'DOOR_CHANGED');
        }

        if (door === null || !door.isActive) {
            throw doorRejected('DOOR_INACTIVE', 'The target door is not in service');
        }

        if (door.doorType !== state.doorType) {
            throw doorRejected('DOOR_TYPE_MISMATCH', 'The target door is of another type');
        }

        // Final guards: appointments_no_overlap_per_door (23P01 → 409 SLOT_UNAVAILABLE) for the
        // booked time, one_truck_at_each_door (23505 → 409 DOOR_OCCUPIED) for a docked truck.
        await tx.appointment.updateMany({
            where: { id: appointmentId, status: state.status, dockDoorId: state.dockDoorId },
            data: { dockDoorId: body.dockDoorId },
        });
        await recordEvent(tx, appointmentId, AppointmentEventType.DOOR_CHANGED, auth.userId, {
            from: state.dockDoorId,
            to: body.dockDoorId,
        });

        const value = await loadAppointment(tx, appointmentId);
        const change = 'appointment.door_changed';
        return { value, state, gridChanged: true, moneyMoved: false, change };
    });

    const appointment = await afterCommit(appointmentId, outcome);
    // The pass prints the door, so DOOR_CHANGED issues a new version.
    await queueLatestGatePass(appointmentId);

    return appointment;
};

/** Corrects the pallet count before departure; lumper charges use the final count. */
export const updatePallets = async (
    auth: AccessClaims,
    appointmentId: string,
    body: UpdatePalletsBody,
): Promise<Appointment> => {
    await findOperatorAppointment(auth, appointmentId);

    const outcome = await withTx(async (tx, lock): Promise<YardOutcome<Appointment>> => {
        const state = await lockYardState(tx, lock, appointmentId);
        assertOpen(state.status);

        const changed = state.palletCount !== body.palletCount;

        if (changed) {
            await tx.appointment.updateMany({
                where: { id: appointmentId, status: state.status },
                data: { palletCount: body.palletCount },
            });
            await recordEvent(
                tx,
                appointmentId,
                AppointmentEventType.PALLETS_UPDATED,
                auth.userId,
                { from: state.palletCount, to: body.palletCount },
            );
        }

        const value = await loadAppointment(tx, appointmentId);
        const change = changed ? 'appointment.pallets_updated' : null;
        return { value, state, gridChanged: false, moneyMoved: false, change };
    });

    return afterCommit(appointmentId, outcome);
};

/**
 * Timer and sweeper entry point: CONFIRMED to NO_SHOW once grace has passed, with the no-show
 * fee posted in the same transaction. Returns false (and changes nothing) when the truck checked
 * in, was cancelled, or is not due yet, so a late or duplicate timer is harmless.
 */
export const markNoShow = async (appointmentId: string): Promise<boolean> => {
    const outcome = await withTx(async (tx, lock): Promise<YardOutcome<boolean>> => {
        const state = await lockYardState(tx, lock, appointmentId);
        const isDue = isPastGracePeriod(state.startsAt, state.dbNow, state.graceMinutes);

        if (state.status !== AppointmentStatus.CONFIRMED || !isDue) {
            return { value: false, state, gridChanged: false, moneyMoved: false, change: null };
        }

        await moveStatus(tx, appointmentId, state.status, AppointmentStatus.NO_SHOW);

        // A null actor marks the system timer in the audit trail.
        const eventId = await recordEvent(tx, appointmentId, AppointmentEventType.NO_SHOW, null, {
            noShowFeePaise: state.noShowFeePaise,
        });
        await postJournal(tx, eventId, noShowFeeJournal(state.noShowFeePaise));

        return {
            value: true,
            state,
            gridChanged: true,
            moneyMoved: state.noShowFeePaise > 0,
            change: 'appointment.status_changed',
        };
    });

    return afterCommit(appointmentId, outcome);
};

/** The fee lines posted on the appointment's NO_SHOW or carrier CANCELLED event. */
const loadFeeLines = async (tx: Tx, appointmentId: string): Promise<JournalLine[]> => {
    return tx.$queryRaw<JournalLine[]>`
        SELECT le.account::text AS account,
               le.direction::text AS direction,
               le.amount_paise AS "amountPaise"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
         WHERE e.appointment_id = ${appointmentId}::uuid
           AND e.event_type IN ('NO_SHOW', 'CANCELLED')
         ORDER BY le.id
    `;
};

/** Waives a no-show or late-cancel fee with the exact reversing journal, at most once. */
export const waiveFee = async (
    auth: AccessClaims,
    appointmentId: string,
    body: WaiveFeeBody,
): Promise<Appointment> => {
    await findOperatorAppointment(auth, appointmentId);

    const outcome = await withTx(async (tx, lock): Promise<YardOutcome<Appointment>> => {
        const state = await lockYardState(tx, lock, appointmentId);

        // The appointment lock serializes waivers; appointment_events_lifecycle_once on
        // FEE_WAIVED is the backstop if this check is ever bypassed.
        const waived = await tx.appointmentEvent.findFirst({
            where: { appointmentId, eventType: AppointmentEventType.FEE_WAIVED },
            select: { id: true },
        });

        if (waived !== null) {
            throw invalidState(state.status, 'ALREADY_WAIVED');
        }

        const feeLines = await loadFeeLines(tx, appointmentId);

        if (feeLines.length === 0) {
            throw invalidState(state.status, 'NO_FEE');
        }

        let waivedPaise = 0;

        for (const line of feeLines) {
            if (line.direction === EntryDirection.DEBIT) {
                waivedPaise += line.amountPaise;
            }
        }

        const eventId = await recordEvent(
            tx,
            appointmentId,
            AppointmentEventType.FEE_WAIVED,
            auth.userId,
            { reason: body.reason, waivedPaise },
        );
        await postJournal(tx, eventId, reversalOf(feeLines));

        // A waiver moves money only; the board and the carrier's list show nothing different.
        const value = await loadAppointment(tx, appointmentId);
        return { value, state, gridChanged: false, moneyMoved: true, change: null };
    });

    return afterCommit(appointmentId, outcome);
};
