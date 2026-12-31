import { ApiError } from '../../lib/apiClient';
import type { components } from '../../lib/apiSchema';
import type { Appointment } from '../appointments/appointmentRules';
import { localDateOf } from '../yard-board/facilityTime';

export type FacilityPolicy = components['schemas']['FacilityLookup'];
export type Availability = components['schemas']['Availability'];
export type AvailabilitySlot = components['schemas']['AvailabilitySlot'];
export type SlotState = 'available' | 'full' | 'too-soon';

export interface BookingWindow {
    today: string;
    lastBookableDate: string;
}

// The API refuses any booking that starts sooner than this (BOOKING_NOTICE_TOO_SHORT)
export const MIN_NOTICE_MINUTES = 30;

const MINUTE_MS = 60_000;
const BOOKING_CODE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const BARE_CODE_PATTERN = /^[A-Z0-9]{8}$/;
const LOCAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** " bhw1-7kq2 " or "BHW17KQ2" → "BHW1-7KQ2"; anything else → null. */
export function normalizeBookingCode(raw: string): string | null {
    const compact = raw.trim().toUpperCase().replace(/\s+/g, '');

    if (BOOKING_CODE_PATTERN.test(compact)) {
        return compact;
    }

    // Codes are often read out over the phone without the dash
    if (BARE_CODE_PATTERN.test(compact)) {
        return `${compact.slice(0, 4)}-${compact.slice(4)}`;
    }

    return null;
}

export function readLocalDate(value: string | null): string | null {
    if (value === null || !LOCAL_DATE_PATTERN.test(value)) {
        return null;
    }

    // JavaScript rolls some impossible dates, such as February 30, into the next month.
    const date = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        return null;
    }

    return value;
}

/** Calendar arithmetic on YYYY-MM-DD strings, independent of the browser's own time zone. */
export function addCalendarDays(date: string, days: number): string {
    const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);

    // Date.UTC rolls months and years over by itself, and UTC has no DST day to skip or repeat
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Today at the facility through today + horizon - 1, the same range the API enforces. */
export function bookingWindowFor(policy: FacilityPolicy, nowMs: number): BookingWindow {
    const today = localDateOf(nowMs, policy.timezone);

    return { today, lastBookableDate: addCalendarDays(today, policy.bookingHorizonDays - 1) };
}

export function clampToWindow(date: string, window: BookingWindow): string {
    if (date < window.today) {
        return window.today;
    }

    if (date > window.lastBookableDate) {
        return window.lastBookableDate;
    }

    return date;
}

export function slotStateOf(slot: AvailabilitySlot, nowMs: number): SlotState {
    if (Date.parse(slot.startsAt) < nowMs + MIN_NOTICE_MINUTES * MINUTE_MS) {
        return 'too-soon';
    }

    if (slot.freeDoors === 0) {
        return 'full';
    }

    return 'available';
}

/**
 * True when `count` back-to-back slots starting at `index` are each bookable. This is only a hint:
 * the server needs one door free across the whole range, so it can still answer 409 SLOT_UNAVAILABLE.
 */
export function canStartRange(
    slots: AvailabilitySlot[],
    index: number,
    count: number,
    slotMinutes: number,
    nowMs: number,
): boolean {
    const first = slots[index];

    if (first === undefined) {
        return false;
    }

    const firstStartMs = Date.parse(first.startsAt);

    for (let offset = 0; offset < count; offset += 1) {
        const slot = slots[index + offset];

        if (slot === undefined || slotStateOf(slot, nowMs) !== 'available') {
            return false;
        }

        // A gap in the grid (a skipped DST hour) breaks the run even when both slots are free
        if (Date.parse(slot.startsAt) !== firstStartMs + offset * slotMinutes * MINUTE_MS) {
            return false;
        }
    }

    return true;
}

export function rangeEndsAt(startsAt: string, slotCount: number, slotMinutes: number): string {
    return new Date(Date.parse(startsAt) + slotCount * slotMinutes * MINUTE_MS).toISOString();
}

/** A reschedule moves the booking without resizing it, so it keeps its original slot count. */
export function slotCountOf(appointment: Appointment, slotMinutes: number): number {
    const durationMinutes =
        (Date.parse(appointment.endsAt) - Date.parse(appointment.startsAt)) / MINUTE_MS;

    return Math.max(1, Math.round(durationMinutes / slotMinutes));
}

export function lateCancelOpensAt(startsAt: string, windowMinutes: number): number {
    return Date.parse(startsAt) - windowMinutes * MINUTE_MS;
}

// Same rule as the API: from (start - window) onward, reschedules stop and carrier cancels cost a fee
export function isInsideLateCancelWindow(
    startsAt: string,
    windowMinutes: number,
    nowMs: number,
): boolean {
    return nowMs >= lateCancelOpensAt(startsAt, windowMinutes);
}

/** The 422 OUTSIDE_BOOKING_HORIZON envelope carries the server's own today and last bookable date. */
export function readHorizonError(error: unknown): BookingWindow | null {
    if (!hasErrorCode(error, 'OUTSIDE_BOOKING_HORIZON') || !(error instanceof ApiError)) {
        return null;
    }

    if (typeof error.details !== 'object' || error.details === null) {
        return null;
    }

    const { today, lastBookableDate } = error.details as {
        today?: unknown;
        lastBookableDate?: unknown;
    };

    if (typeof today !== 'string' || typeof lastBookableDate !== 'string') {
        return null;
    }

    return { today, lastBookableDate };
}

export function hasErrorCode(error: unknown, code: string): boolean {
    if (!(error instanceof ApiError)) {
        return false;
    }

    const actual: string = error.code;
    return actual === code;
}

// A booking answer that changes free-door counts: the grid behind the dialog must reload
export function isSlotConflict(error: unknown): boolean {
    return (
        hasErrorCode(error, 'SLOT_UNAVAILABLE') ||
        hasErrorCode(error, 'DAILY_CAP_REACHED') ||
        hasErrorCode(error, 'BOOKING_NOTICE_TOO_SHORT')
    );
}
