import { TZDate } from '@date-fns/tz';
import { addDays, format } from 'date-fns';

/** Facility-local opening hours as stored: `HH:MM` wall-clock times and a slot length. */
export interface OperatingHours {
    opensAt: string;
    closesAt: string;
    slotMinutes: number;
}

/** One bookable start time: the UTC instant clients send back, and its local label. */
export interface SlotStart {
    startsAt: string;
    localTime: string;
}

/** A facility-local calendar day as a half-open UTC range [start, end). */
export interface LocalDayBounds {
    start: Date;
    end: Date;
}

interface CalendarDate {
    year: number;
    monthIndex: number;
    day: number;
}

const parseLocalDate = (date: string): CalendarDate => {
    return {
        year: Number(date.slice(0, 4)),
        monthIndex: Number(date.slice(5, 7)) - 1,
        day: Number(date.slice(8, 10)),
    };
};

const minutesOfDay = (clockTime: string): number => {
    return Number(clockTime.slice(0, 2)) * 60 + Number(clockTime.slice(3, 5));
};

/** UTC ISO string ending in `Z`, the only timestamp format the API accepts and returns. */
export const toUtcIso = (instant: Date): string => {
    // TZDate.toISOString() prints the zone offset (+05:30), so copy the instant into a plain Date.
    return new Date(instant.getTime()).toISOString();
};

/** The calendar date (`YYYY-MM-DD`) the facility's wall clock shows at this instant. */
export const localDateOf = (instant: Date, timeZone: string): string => {
    return format(new TZDate(instant, timeZone), 'yyyy-MM-dd');
};

/** Calendar arithmetic on `YYYY-MM-DD` strings. */
export const addCalendarDays = (date: string, days: number): string => {
    const { year, monthIndex, day } = parseLocalDate(date);

    // A calendar date has no zone or clock change, so UTC day steps are exactly one date each.
    return new Date(Date.UTC(year, monthIndex, day + days)).toISOString().slice(0, 10);
};

/** Local midnight to the next local midnight: 24 hours, or 23 / 25 on clock-change days. */
export const localDayBounds = (date: string, timeZone: string): LocalDayBounds => {
    const { year, monthIndex, day } = parseLocalDate(date);
    const start = new TZDate(year, monthIndex, day, timeZone);

    // addDays moves the local calendar day; adding 24 h would land on 01:00 or 23:00 across DST.
    const end = addDays(start, 1);

    return { start: new Date(start.getTime()), end: new Date(end.getTime()) };
};

/**
 * Every slot start between opening and closing time on one local date, in local order. A local
 * time that does not exist (inside a spring-forward gap) is skipped; a time that occurs twice
 * (fall-back) appears once, at its first occurrence.
 */
export const buildSlotGrid = (
    date: string,
    hours: OperatingHours,
    timeZone: string,
): SlotStart[] => {
    const { year, monthIndex, day } = parseLocalDate(date);
    const opensAt = minutesOfDay(hours.opensAt);
    const closesAt = minutesOfDay(hours.closesAt);
    const step = hours.slotMinutes;
    const slots: SlotStart[] = [];

    for (let minute = opensAt; minute + step <= closesAt; minute += step) {
        const hour = Math.floor(minute / 60);
        const minuteOfHour = minute % 60;
        const local = new TZDate(year, monthIndex, day, hour, minuteOfHour, timeZone);

        // TZDate moves a gap time forward (02:30 becomes 03:30), which would duplicate a real slot.
        if (local.getHours() !== hour || local.getMinutes() !== minuteOfHour) {
            continue;
        }

        slots.push({ startsAt: toUtcIso(local), localTime: format(local, 'HH:mm') });
    }

    return slots;
};

/** Bookable dates run from today through `horizonDays - 1` days ahead, in facility-local dates. */
export const isWithinBookingHorizon = (
    date: string,
    today: string,
    horizonDays: number,
): boolean => {
    const lastBookableDate = addCalendarDays(today, horizonDays - 1);

    // YYYY-MM-DD strings sort in calendar order, so plain string comparison is exact.
    return date >= today && date <= lastBookableDate;
};
