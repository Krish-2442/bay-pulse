import { OrgStatus, UserRole, type DoorType } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { redis } from '../../infra/redis/redis-client.js';
import { AppError } from '../../shared/app-error.js';
import {
    addCalendarDays,
    buildSlotGrid,
    isWithinBookingHorizon,
    localDateOf,
    localDayBounds,
    type LocalDayBounds,
} from '../../shared/facility-time.js';
import { createLogger } from '../../shared/logger.js';
import {
    FREE_PLAN_ACTIVE_DOOR_LIMIT,
    getEntitlements,
    type PlanTier,
} from '../billing/entitlements.service.js';
import { assertTenantAccess } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import {
    availabilitySchema,
    type Availability,
    type AvailabilityQuery,
} from './facilities.validation.js';

/** The facility fields the grid needs, plus whether it is its operator's oldest facility. */
interface FacilitySchedule {
    id: string;
    operatorOrgId: string;
    operatorStatus: OrgStatus;
    timezone: string;
    opensAt: string;
    closesAt: string;
    slotMinutes: number;
    isOldest: boolean;
}

interface DoorBooking {
    doorId: string;
    startsAt: Date;
    endsAt: Date;
}

type CacheLookup =
    | { outcome: 'hit'; availability: Availability }
    | { outcome: 'miss' }
    | { outcome: 'unavailable' };

export const AVAILABILITY_TTL_SECONDS = 60;

const logger = createLogger('availability');

export const availabilityKey = (facilityId: string, date: string, doorType: DoorType): string => {
    return `avail:${facilityId}:${date}:${doorType}`;
};

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

const loadSchedule = async (facilityId: string): Promise<FacilitySchedule | null> => {
    const rows = await prisma.$queryRaw<FacilitySchedule[]>`
        SELECT f.id,
               f.organization_id AS "operatorOrgId",
               o.status::text AS "operatorStatus",
               f.timezone,
               to_char(f.opens_at, 'HH24:MI') AS "opensAt",
               to_char(f.closes_at, 'HH24:MI') AS "closesAt",
               f.slot_minutes AS "slotMinutes",
               f.id = (SELECT oldest.id
                         FROM facilities oldest
                        WHERE oldest.organization_id = f.organization_id
                        ORDER BY oldest.created_at, oldest.id
                        LIMIT 1) AS "isOldest"
          FROM facilities f
          JOIN organizations o ON o.id = f.organization_id
         WHERE f.id = ${facilityId}::uuid
    `;

    return rows[0] ?? null;
};

// Carriers see any active operator's grid (found by booking code); staff see only their own.
const assertCanView = (auth: AccessClaims, schedule: FacilitySchedule): void => {
    if (auth.role === UserRole.CARRIER_DISPATCHER) {
        if (schedule.operatorStatus === OrgStatus.SUSPENDED) {
            throw notFound();
        }

        return;
    }

    assertTenantAccess(auth, [schedule.operatorOrgId], 'read');
};

/** The grid's visibility rule on its own, for the live availability stream ticket. */
export const assertAvailabilityAccess = async (
    auth: AccessClaims,
    facilityId: string,
): Promise<void> => {
    const schedule = await loadSchedule(facilityId);

    if (schedule === null) {
        throw notFound();
    }

    assertCanView(auth, schedule);
};

/** Free plan: only the oldest facility and its first 4 active doors (id order) take bookings. */
const loadBookableDoorIds = async (
    schedule: FacilitySchedule,
    doorType: DoorType,
    plan: PlanTier,
): Promise<string[]> => {
    if (plan === 'FREE' && !schedule.isOldest) {
        return [];
    }

    // LIMIT NULL means no limit, which is the Pro case.
    const doorLimit = plan === 'FREE' ? FREE_PLAN_ACTIVE_DOOR_LIMIT : null;
    const rows = await prisma.$queryRaw<{ id: string }[]>`
        WITH bookable AS (
            SELECT id, door_type
              FROM dock_doors
             WHERE facility_id = ${schedule.id}::uuid
               AND is_active
             ORDER BY id
             LIMIT ${doorLimit}::int
        )
        SELECT id FROM bookable WHERE door_type = ${doorType}::door_type ORDER BY id
    `;

    return rows.map((row) => row.id);
};

const loadDoorBookings = async (doorIds: string[], day: LocalDayBounds): Promise<DoorBooking[]> => {
    if (doorIds.length === 0) {
        return [];
    }

    // Same statuses as appointments_no_overlap_per_door: exactly the bookings that hold a door.
    return prisma.$queryRaw<DoorBooking[]>`
        SELECT dock_door_id AS "doorId", starts_at AS "startsAt", ends_at AS "endsAt"
          FROM appointments
         WHERE dock_door_id = ANY(${doorIds}::uuid[])
           AND status IN ('CONFIRMED', 'CHECKED_IN', 'AT_DOOR')
           AND starts_at < ${day.end}
           AND ends_at > ${day.start}
    `;
};

const countFreeDoors = (
    slotStartMs: number,
    slotEndMs: number,
    doorIds: string[],
    bookings: DoorBooking[],
): number => {
    const busyDoors = new Set<string>();

    for (const booking of bookings) {
        // Half-open ranges: a booking ending exactly at the slot start does not block it.
        if (booking.startsAt.getTime() < slotEndMs && booking.endsAt.getTime() > slotStartMs) {
            busyDoors.add(booking.doorId);
        }
    }

    return doorIds.length - busyDoors.size;
};

const computeAvailability = async (
    schedule: FacilitySchedule,
    query: AvailabilityQuery,
    plan: PlanTier,
): Promise<Availability> => {
    const slotStarts = buildSlotGrid(query.date, schedule, schedule.timezone);
    const doorIds = await loadBookableDoorIds(schedule, query.doorType, plan);
    const day = localDayBounds(query.date, schedule.timezone);
    const bookings = await loadDoorBookings(doorIds, day);
    const slotMs = schedule.slotMinutes * 60_000;

    const slots = slotStarts.map((slot) => {
        const startMs = Date.parse(slot.startsAt);
        const freeDoors = countFreeDoors(startMs, startMs + slotMs, doorIds, bookings);

        return { startsAt: slot.startsAt, localTime: slot.localTime, freeDoors };
    });

    return {
        facilityId: schedule.id,
        date: query.date,
        doorType: query.doorType,
        timezone: schedule.timezone,
        slotMinutes: schedule.slotMinutes,
        slots,
    };
};

const parseCached = (raw: string): Availability | null => {
    try {
        const parsed = availabilitySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
};

const lookupCache = async (key: string): Promise<CacheLookup> => {
    let raw: string | null;

    try {
        raw = await redis.get(key);
    } catch (error) {
        logger.warn({ err: error, key }, 'Availability cache unreachable; reading PostgreSQL');
        return { outcome: 'unavailable' };
    }

    if (raw === null) {
        return { outcome: 'miss' };
    }

    // A corrupted entry, or one written by an older release, is rebuilt from PostgreSQL.
    const availability = parseCached(raw);
    return availability === null ? { outcome: 'miss' } : { outcome: 'hit', availability };
};

const writeCache = async (key: string, availability: Availability): Promise<void> => {
    try {
        await redis.set(key, JSON.stringify(availability), 'EX', AVAILABILITY_TTL_SECONDS);
    } catch (error) {
        logger.warn({ err: error, key }, 'Availability cache write failed');
    }
};

/**
 * Free doors per slot for one facility-local date and door type. Cache-aside on
 * `avail:{facilityId}:{date}:{doorType}` (60 s); while Redis is unreachable PostgreSQL answers
 * alone. Free-door counts only, never who booked.
 */
export const getAvailability = async (
    auth: AccessClaims,
    facilityId: string,
    query: AvailabilityQuery,
): Promise<Availability> => {
    const schedule = await loadSchedule(facilityId);

    if (schedule === null) {
        throw notFound();
    }

    assertCanView(auth, schedule);

    // The operator's plan sets the horizon and the bookable doors, whoever is asking.
    const operator = await getEntitlements(schedule.operatorOrgId);

    if (operator === null) {
        throw notFound();
    }

    const horizonDays = operator.limits.bookingHorizonDays;
    const today = localDateOf(new Date(), schedule.timezone);

    if (!isWithinBookingHorizon(query.date, today, horizonDays)) {
        const lastBookableDate = addCalendarDays(today, horizonDays - 1);
        const message = `Pick a facility-local date from ${today} to ${lastBookableDate}`;
        throw new AppError('OUTSIDE_BOOKING_HORIZON', message, 422, { today, lastBookableDate });
    }

    const key = availabilityKey(facilityId, query.date, query.doorType);
    const cached = await lookupCache(key);

    if (cached.outcome === 'hit') {
        return cached.availability;
    }

    const availability = await computeAvailability(schedule, query, operator.plan);

    // Skipped while Redis is unreachable: a second timed-out command would only add latency.
    if (cached.outcome === 'miss') {
        await writeCache(key, availability);
    }

    return availability;
};

/**
 * Drops the cached grids a booking change made stale: the given facility-local dates for one door
 * type. The keys are known exactly, so no SCAN is needed, and UNLINK frees them off the main
 * Redis thread. Call it only after the change has committed.
 */
export const invalidateAvailabilityDays = async (
    facilityId: string,
    dates: string[],
    doorType: DoorType,
): Promise<void> => {
    const keys = [...new Set(dates)].map((date) => availabilityKey(facilityId, date, doorType));

    if (keys.length === 0) {
        return;
    }

    try {
        await redis.unlink(...keys);
    } catch (error) {
        // The booking stands; the 60 s TTL bounds how long a stale grid can survive.
        logger.error({ err: error, keys }, 'Availability cache invalidation failed');
    }
};

/**
 * Drops every cached grid of one facility (all dates, both door types). Call it only after the
 * change has committed: a request between an early delete and the commit would re-cache old rows.
 */
export const invalidateAvailability = async (facilityId: string): Promise<void> => {
    try {
        const keys: string[] = [];

        // SCAN walks the keyspace in small pages; KEYS would block every other client meanwhile.
        const scan = redis.scanStream({ match: `avail:${facilityId}:*`, count: 100 });

        for await (const batch of scan) {
            keys.push(...(batch as string[]));
        }

        // UNLINK frees memory on a background thread instead of inside the command.
        if (keys.length > 0) {
            await redis.unlink(...keys);
        }
    } catch (error) {
        // The committed change stands; the 60 s TTL bounds how long a stale grid can survive.
        logger.error({ err: error, facilityId }, 'Availability cache invalidation failed');
    }
};
