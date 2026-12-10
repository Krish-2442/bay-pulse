import { randomInt } from 'node:crypto';

import type { Request } from 'express';

import type { DockDoor, Facility as FacilityRow } from '../../generated/prisma/client.js';
import { OrgStatus } from '../../generated/prisma/enums.js';
import { idSchema } from '../../http/openapi/common.openapi.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { withTx, type LockRows, type Tx } from '../../infra/db/tx.js';
import { AppError } from '../../shared/app-error.js';
import { readDatabaseError, SqlState } from '../../shared/pg-errors.js';
import type { OperatorOrgResolver } from '../billing/entitlements.middleware.js';
import {
    FREE_PLAN_ACTIVE_DOOR_LIMIT,
    FREE_PLAN_FACILITY_LIMIT,
    getEntitlements,
    type PlanTier,
} from '../billing/entitlements.service.js';
import { assertTenantAccess } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import { announceAvailabilityReset } from '../stream/stream-events.js';
import { invalidateAvailability } from './availability.service.js';
import type {
    CreateDoorBody,
    CreateFacilityBody,
    Door,
    DoorList,
    DoorParams,
    Facility,
    FacilityList,
    FacilityLookup,
    UpdateDoorBody,
    UpdateFacilityBody,
} from './facilities.validation.js';

// No 0/O or 1/I, so a code read out over the phone cannot be misheard.
const BOOKING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOOKING_CODE_ATTEMPTS = 3;

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

// time(0) columns travel as Date values on 1970-01-01 UTC.
const clockTimeToDate = (clockTime: string): Date => new Date(`1970-01-01T${clockTime}:00.000Z`);

const dateToClockTime = (value: Date): string => value.toISOString().slice(11, 16);

const randomBlock = (): string => {
    let block = '';

    for (let index = 0; index < 4; index += 1) {
        block += BOOKING_CODE_ALPHABET.charAt(randomInt(BOOKING_CODE_ALPHABET.length));
    }

    return block;
};

export const generateBookingCode = (): string => `${randomBlock()}-${randomBlock()}`;

const toFacility = (row: FacilityRow): Facility => {
    return {
        id: row.id,
        bookingCode: row.bookingCode,
        name: row.name,
        timezone: row.timezone,
        opensAt: dateToClockTime(row.opensAt),
        closesAt: dateToClockTime(row.closesAt),
        // facilities_slot_minutes_check only admits 15, 30 or 60.
        slotMinutes: row.slotMinutes as Facility['slotMinutes'],
        maxSlotsPerBooking: row.maxSlotsPerBooking,
        graceMinutes: row.graceMinutes,
        freeMinutes: row.freeMinutes,
        lateCancelWindowMinutes: row.lateCancelWindowMinutes,
        maxDailyAppointments: row.maxDailyAppointments,
        detentionBlockPaise: row.detentionBlockPaise,
        lumperPalletPaise: row.lumperPalletPaise,
        noShowFeePaise: row.noShowFeePaise,
        lateCancelFeePaise: row.lateCancelFeePaise,
        createdAt: row.createdAt.toISOString(),
    };
};

const toDoor = (row: DockDoor): Door => {
    return {
        id: row.id,
        facilityId: row.facilityId,
        code: row.code,
        doorType: row.doorType,
        isActive: row.isActive,
    };
};

const facilityLimitReached = (): AppError => {
    const message = 'The Free plan includes one facility; upgrade to Pro to add more';
    return new AppError('PLAN_LIMIT_REACHED', message, 402, {
        resource: 'facilities',
        limit: FREE_PLAN_FACILITY_LIMIT,
    });
};

const doorLimitReached = (): AppError => {
    const message = 'The Free plan allows 4 active doors per facility; upgrade to Pro for more';
    return new AppError('PLAN_LIMIT_REACHED', message, 402, {
        resource: 'activeDoors',
        limit: FREE_PLAN_ACTIVE_DOOR_LIMIT,
    });
};

const isBookingCodeCollision = (error: unknown): boolean => {
    const info = readDatabaseError(error);

    return (
        info?.sqlState === SqlState.UNIQUE_VIOLATION &&
        info.constraint === 'facilities_booking_code_key'
    );
};

/** Organization that owns the facility, or null for an unknown id. Used by the rate limiter. */
export const findOperatorOrgId = async (facilityId: string): Promise<string | null> => {
    const facility = await prisma.facility.findUnique({
        where: { id: facilityId },
        select: { organizationId: true },
    });

    return facility?.organizationId ?? null;
};

/**
 * Rate-limit resolver for /facilities/:fid routes. The limiter runs before validate(), so the raw
 * path segment is parsed here; a malformed or unknown id answers 404 before any counter is spent.
 */
export const resolveFacilityOperator: OperatorOrgResolver = async (req: Request) => {
    const parsed = idSchema.safeParse(req.params.fid);

    if (!parsed.success) {
        throw notFound();
    }

    const operatorOrgId = await findOperatorOrgId(parsed.data);

    if (operatorOrgId === null) {
        throw notFound();
    }

    return operatorOrgId;
};

/** Facilities of the caller's organization, oldest first (the Free plan books the oldest). */
export const listFacilities = async (orgId: string | null): Promise<FacilityList> => {
    // Platform admins belong to no organization, so their own list is empty.
    if (orgId === null) {
        return { items: [] };
    }

    const rows = await prisma.facility.findMany({
        where: { organizationId: orgId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    return { items: rows.map(toFacility) };
};

const insertFacility = async (
    tx: Tx,
    lock: LockRows,
    operatorOrgId: string,
    plan: PlanTier,
    body: CreateFacilityBody,
): Promise<FacilityRow> => {
    // The organization row lock serializes creates, so two parallel requests cannot both pass
    // the count below and leave a Free operator with two facilities.
    await lock('organizations', [operatorOrgId]);

    if (plan === 'FREE') {
        const existing = await tx.facility.count({ where: { organizationId: operatorOrgId } });

        if (existing >= FREE_PLAN_FACILITY_LIMIT) {
            throw facilityLimitReached();
        }
    }

    const { opensAt, closesAt, ...settings } = body;

    return tx.facility.create({
        data: {
            ...settings,
            organizationId: operatorOrgId,
            bookingCode: generateBookingCode(),
            opensAt: clockTimeToDate(opensAt),
            closesAt: clockTimeToDate(closesAt),
        },
    });
};

/**
 * Creates a facility with a fresh booking code. The unique index is the real collision guard;
 * a collision aborts the transaction, so the whole transaction runs again with a new code.
 */
export const createFacility = async (
    operatorOrgId: string,
    plan: PlanTier,
    body: CreateFacilityBody,
): Promise<Facility> => {
    const insertOnce = (): Promise<FacilityRow> => {
        return withTx((tx, lock) => insertFacility(tx, lock, operatorOrgId, plan, body));
    };

    for (let attempt = 1; attempt < BOOKING_CODE_ATTEMPTS; attempt += 1) {
        try {
            return toFacility(await insertOnce());
        } catch (error) {
            if (!isBookingCodeCollision(error)) {
                throw error;
            }
        }
    }

    // Last attempt: any error, including a third collision, reaches the caller.
    return toFacility(await insertOnce());
};

export const updateFacility = async (
    auth: AccessClaims,
    facilityId: string,
    body: UpdateFacilityBody,
): Promise<Facility> => {
    const current = await prisma.facility.findUnique({
        where: { id: facilityId },
        select: { organizationId: true },
    });

    if (current === null) {
        throw notFound();
    }

    assertTenantAccess(auth, [current.organizationId], 'write');

    const { opensAt, closesAt, ...settings } = body;

    // The CHECK constraints re-validate the merged row: a partial update can still break a rule
    // (for example a new slot length that no longer divides the open hours) and answers 422.
    const row = await prisma.facility.update({
        where: { id: facilityId },
        data: {
            ...settings,
            opensAt: opensAt === undefined ? undefined : clockTimeToDate(opensAt),
            closesAt: closesAt === undefined ? undefined : clockTimeToDate(closesAt),
        },
    });

    // The single-statement update has committed by now, so no request can re-cache old hours.
    await invalidateAvailability(facilityId);
    await announceAvailabilityReset(facilityId);

    return toFacility(row);
};

/** Booking rules a carrier sees after typing the code an operator shared with them. */
export const lookupFacility = async (bookingCode: string): Promise<FacilityLookup> => {
    const row = await prisma.facility.findUnique({
        where: { bookingCode },
        include: { organization: { select: { name: true, status: true } } },
    });

    // A suspended operator's facility looks exactly like an unknown code.
    if (row === null || row.organization.status === OrgStatus.SUSPENDED) {
        throw notFound();
    }

    const operator = await getEntitlements(row.organizationId);

    if (operator === null) {
        throw notFound();
    }

    return {
        id: row.id,
        name: row.name,
        operatorOrgId: row.organizationId,
        operatorName: row.organization.name,
        timezone: row.timezone,
        opensAt: dateToClockTime(row.opensAt),
        closesAt: dateToClockTime(row.closesAt),
        slotMinutes: row.slotMinutes,
        maxSlotsPerBooking: row.maxSlotsPerBooking,
        graceMinutes: row.graceMinutes,
        lateCancelWindowMinutes: row.lateCancelWindowMinutes,
        noShowFeePaise: row.noShowFeePaise,
        lateCancelFeePaise: row.lateCancelFeePaise,
        bookingHorizonDays: operator.limits.bookingHorizonDays,
    };
};

export const listDoors = async (auth: AccessClaims, facilityId: string): Promise<DoorList> => {
    const facility = await prisma.facility.findUnique({
        where: { id: facilityId },
        select: { organizationId: true },
    });

    if (facility === null) {
        throw notFound();
    }

    assertTenantAccess(auth, [facility.organizationId], 'read');

    const rows = await prisma.dockDoor.findMany({
        where: { facilityId },
        orderBy: { id: 'asc' },
    });

    return { items: rows.map(toDoor) };
};

// A facility never changes owner, so the tenant check runs before the lock and another tenant's
// request never holds this row even briefly.
const lockOwnedFacility = async (
    tx: Tx,
    lock: LockRows,
    auth: AccessClaims,
    facilityId: string,
): Promise<void> => {
    const facility = await tx.facility.findUnique({
        where: { id: facilityId },
        select: { organizationId: true },
    });

    if (facility === null) {
        throw notFound();
    }

    assertTenantAccess(auth, [facility.organizationId], 'write');

    // Serializes door changes per facility, so two requests cannot both see 3 active doors.
    await lock('facilities', [facilityId]);
};

const assertActiveDoorCapacity = async (
    tx: Tx,
    facilityId: string,
    plan: PlanTier,
): Promise<void> => {
    if (plan !== 'FREE') {
        return;
    }

    const activeDoors = await tx.dockDoor.count({ where: { facilityId, isActive: true } });

    if (activeDoors >= FREE_PLAN_ACTIVE_DOOR_LIMIT) {
        throw doorLimitReached();
    }
};

/** A duplicate code fails on dock_doors_facility_id_code_key and answers 409 INVALID_STATE. */
export const createDoor = async (
    auth: AccessClaims,
    plan: PlanTier,
    facilityId: string,
    body: CreateDoorBody,
): Promise<Door> => {
    const row = await withTx(async (tx, lock) => {
        await lockOwnedFacility(tx, lock, auth, facilityId);
        await assertActiveDoorCapacity(tx, facilityId, plan);

        return tx.dockDoor.create({
            data: { facilityId, code: body.code, doorType: body.doorType },
        });
    });

    // withTx has committed, so a cache refill now reads the new door.
    await invalidateAvailability(facilityId);
    await announceAvailabilityReset(facilityId);

    return toDoor(row);
};

/** Rename, deactivate or reactivate. Doors are never deleted: past appointments point at them. */
export const updateDoor = async (
    auth: AccessClaims,
    plan: PlanTier,
    params: DoorParams,
    body: UpdateDoorBody,
): Promise<Door> => {
    const row = await withTx(async (tx, lock) => {
        await lockOwnedFacility(tx, lock, auth, params.fid);

        const door = await tx.dockDoor.findFirst({
            where: { id: params.doorId, facilityId: params.fid },
        });

        if (door === null) {
            throw notFound();
        }

        // Only a door coming back into service counts against the cap.
        if (body.isActive === true && !door.isActive) {
            await assertActiveDoorCapacity(tx, params.fid, plan);
        }

        return tx.dockDoor.update({
            where: { id: door.id },
            data: { code: body.code, isActive: body.isActive },
        });
    });

    await invalidateAvailability(params.fid);
    await announceAvailabilityReset(params.fid);

    return toDoor(row);
};
