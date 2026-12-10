import { AppError } from '../../shared/app-error.js';
import {
    addCalendarDays,
    buildSlotGrid,
    isWithinBookingHorizon,
    localDateOf,
    type OperatingHours,
} from '../../shared/facility-time.js';

/** The facility settings that decide which slot ranges can be booked. */
export interface SlotPolicy extends OperatingHours {
    timezone: string;
    maxSlotsPerBooking: number;
}

/** A bookable interval [startsAt, endsAt) and the facility-local date it starts on. */
export interface SlotRange {
    startsAt: Date;
    endsAt: Date;
    localDate: string;
}

export const MIN_NOTICE_MINUTES = 30;

const MINUTE_MS = 60_000;

const outsideOperatingHours = (message: string): AppError => {
    return new AppError('OUTSIDE_OPERATING_HOURS', message, 422);
};

// Same envelope as validate(), so clients show it next to the slotCount field.
const tooManySlots = (maxSlots: number): AppError => {
    const message = `This facility allows at most ${maxSlots} slots per booking`;
    const issue = { location: 'body', path: 'slotCount', code: 'too_big', message };

    return new AppError('VALIDATION_FAILED', 'Invalid request input', 400, { issues: [issue] });
};

/**
 * Accepts `startsAt` only if it is a slot of the facility's grid on its local date, and only if
 * all `slotCount` slots follow it back to back before closing time.
 */
export const resolveSlotRange = (
    policy: SlotPolicy,
    startsAt: Date,
    slotCount: number,
): SlotRange => {
    if (slotCount > policy.maxSlotsPerBooking) {
        throw tooManySlots(policy.maxSlotsPerBooking);
    }

    const localDate = localDateOf(startsAt, policy.timezone);
    const grid = buildSlotGrid(localDate, policy, policy.timezone);
    const startMs = startsAt.getTime();
    const slotMs = policy.slotMinutes * MINUTE_MS;
    const first = grid.findIndex((slot) => Date.parse(slot.startsAt) === startMs);

    if (first === -1) {
        throw outsideOperatingHours('Pick a slot start from the availability grid');
    }

    // Every later slot must exist and start exactly one slot length after the previous one, which
    // rules out running past closing time or across a repeated daylight-saving hour.
    for (let offset = 1; offset < slotCount; offset += 1) {
        const slot = grid[first + offset];

        if (slot === undefined || Date.parse(slot.startsAt) !== startMs + offset * slotMs) {
            throw outsideOperatingHours('The booking must end by closing time');
        }
    }

    return { startsAt, endsAt: new Date(startMs + slotCount * slotMs), localDate };
};

/** The slot the facility clock is in at `now`, or null while the facility is closed. */
export const currentSlotStart = (policy: SlotPolicy, now: Date): Date | null => {
    const today = localDateOf(now, policy.timezone);
    const slotMs = policy.slotMinutes * MINUTE_MS;
    const nowMs = now.getTime();

    for (const slot of buildSlotGrid(today, policy, policy.timezone)) {
        const startMs = Date.parse(slot.startsAt);

        if (startMs <= nowMs && nowMs < startMs + slotMs) {
            return new Date(startMs);
        }
    }

    return null;
};

/** The local date must fall from today through `horizonDays - 1` days ahead (7 Free, 30 Pro). */
export const assertWithinHorizon = (
    localDate: string,
    today: string,
    horizonDays: number,
): void => {
    if (isWithinBookingHorizon(localDate, today, horizonDays)) {
        return;
    }

    const lastBookableDate = addCalendarDays(today, horizonDays - 1);
    const message = `Pick a facility-local date from ${today} to ${lastBookableDate}`;

    throw new AppError('OUTSIDE_BOOKING_HORIZON', message, 422, { today, lastBookableDate });
};

export const assertBookingNotice = (startsAt: Date, now: Date): void => {
    const earliestMs = now.getTime() + MIN_NOTICE_MINUTES * MINUTE_MS;

    if (startsAt.getTime() < earliestMs) {
        const message = `Book at least ${MIN_NOTICE_MINUTES} minutes ahead`;
        const details = { earliestStartsAt: new Date(earliestMs).toISOString() };

        throw new AppError('BOOKING_NOTICE_TOO_SHORT', message, 422, details);
    }
};

/** The late-cancel window opens `windowMinutes` before the start and stays open afterwards. */
export const isInsideLateCancelWindow = (
    startsAt: Date,
    now: Date,
    windowMinutes: number,
): boolean => {
    return now.getTime() >= startsAt.getTime() - windowMinutes * MINUTE_MS;
};

/** From this moment the truck counts as a no-show instead of a late arrival. */
export const isPastGracePeriod = (startsAt: Date, now: Date, graceMinutes: number): boolean => {
    return now.getTime() >= startsAt.getTime() + graceMinutes * MINUTE_MS;
};

/** Check-in is open until the last instant of grace (inclusive); early arrivals are welcome. */
export const assertCheckInOnTime = (startsAt: Date, now: Date, graceMinutes: number): void => {
    const graceEndsMs = startsAt.getTime() + graceMinutes * MINUTE_MS;

    if (now.getTime() > graceEndsMs) {
        const message = 'The grace period after the start time has ended';
        const details = { graceEndedAt: new Date(graceEndsMs).toISOString() };

        throw new AppError('GRACE_PERIOD_ENDED', message, 409, details);
    }
};
