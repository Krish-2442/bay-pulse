// Facility-local time with the browser's built-in Intl API: every instant arrives in UTC and is
// converted only when drawn, so no date library ships in the bundle.

const clockFormatters = new Map<string, Intl.DateTimeFormat>();
const partFormatters = new Map<string, Intl.DateTimeFormat>();
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const dayFormatters = new Map<string, Intl.DateTimeFormat>();

export const MINUTES_PER_DAY = 24 * 60;

function clockFormatter(timeZone: string): Intl.DateTimeFormat {
    let formatter = clockFormatters.get(timeZone);

    if (formatter === undefined) {
        formatter = new Intl.DateTimeFormat('en-IN', {
            timeZone,
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        });
        clockFormatters.set(timeZone, formatter);
    }

    return formatter;
}

function partFormatter(timeZone: string): Intl.DateTimeFormat {
    let formatter = partFormatters.get(timeZone);

    if (formatter === undefined) {
        formatter = new Intl.DateTimeFormat('en-GB', {
            timeZone,
            hour: 'numeric',
            minute: 'numeric',
            hourCycle: 'h23',
        });
        partFormatters.set(timeZone, formatter);
    }

    return formatter;
}

function dateFormatter(timeZone: string): Intl.DateTimeFormat {
    let formatter = dateFormatters.get(timeZone);

    if (formatter === undefined) {
        // en-CA prints dates as YYYY-MM-DD, the same shape the API expects in ?date=
        formatter = new Intl.DateTimeFormat('en-CA', { timeZone });
        dateFormatters.set(timeZone, formatter);
    }

    return formatter;
}

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
    let formatter = dayFormatters.get(timeZone);

    if (formatter === undefined) {
        formatter = new Intl.DateTimeFormat('en-IN', {
            timeZone,
            weekday: 'short',
            day: '2-digit',
            month: 'short',
        });
        dayFormatters.set(timeZone, formatter);
    }

    return formatter;
}

/** "Mon, 14 Dec" in the facility's zone, for tables and drawers that span several days. */
export function formatLocalDay(instant: string | number, timeZone: string): string {
    return dayFormatter(timeZone).format(new Date(instant));
}

/** "14:30" in the facility's zone. */
export function formatLocalTime(instant: string | number, timeZone: string): string {
    return clockFormatter(timeZone).format(new Date(instant));
}

/** Minutes since local midnight (wall clock), used to place tiles and the now line on the axis. */
export function localMinutesOf(instant: string | number, timeZone: string): number {
    const parts = partFormatter(timeZone).formatToParts(new Date(instant));
    let hours = 0;
    let minutes = 0;

    for (const part of parts) {
        if (part.type === 'hour') {
            hours = Number(part.value);
        }

        if (part.type === 'minute') {
            minutes = Number(part.value);
        }
    }

    return hours * 60 + minutes;
}

/** The facility-local calendar date (YYYY-MM-DD) of an instant. */
export function localDateOf(instant: string | number, timeZone: string): string {
    return dateFormatter(timeZone).format(new Date(instant));
}

/** "Asia/Kolkata · IST" for the timezone pill. */
export function zoneLabel(timeZone: string, at: number): string {
    const parts = new Intl.DateTimeFormat('en-IN', {
        timeZone,
        timeZoneName: 'short',
    }).formatToParts(new Date(at));
    const zoneName = parts.find((part) => part.type === 'timeZoneName')?.value;

    return zoneName === undefined ? timeZone : `${timeZone} · ${zoneName}`;
}

/** "06:00" → 360. */
export function clockToMinutes(clock: string): number {
    const [hours = '0', minutes = '0'] = clock.split(':');

    return Number(hours) * 60 + Number(minutes);
}

/** Whole minutes between two instants, never negative. */
export function minutesBetween(fromMs: number, toMs: number): number {
    return Math.max(0, Math.floor((toMs - fromMs) / 60_000));
}

/** "45 min" or "2 h 05 min" for waiting and detention counters. */
export function formatDuration(totalMinutes: number): string {
    if (totalMinutes < 60) {
        return `${totalMinutes} min`;
    }

    const hours = Math.floor(totalMinutes / 60);
    const minutes = String(totalMinutes % 60).padStart(2, '0');

    return `${hours} h ${minutes} min`;
}
