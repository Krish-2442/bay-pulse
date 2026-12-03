const LOCALE = 'en-IN';

const RUPEES = new Intl.NumberFormat(LOCALE, {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
});

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * Formats integer paise as rupees with Indian digit grouping, for example 12345678 → ₹1,23,456.78.
 * Rupees and paise are split with integer arithmetic, so no floating-point value is ever formatted.
 */
export const formatInr = (paise: number): string => {
    if (!Number.isSafeInteger(paise)) {
        throw new RangeError(`Money must be a whole number of paise, received ${paise}`);
    }

    const absolute = Math.abs(paise);
    const fraction = absolute % 100;
    const rupees = (absolute - fraction) / 100;
    const sign = paise < 0 ? '-' : '';

    return `${sign}${RUPEES.format(rupees)}.${String(fraction).padStart(2, '0')}`;
};

const parseInstant = (isoInstant: string): Date => {
    const instant = new Date(isoInstant);

    if (Number.isNaN(instant.getTime())) {
        throw new RangeError(`Expected an ISO 8601 instant, received "${isoInstant}"`);
    }

    return instant;
};

/** Facility-local date and time with the zone name, for example "Thu, 3 Dec, 2026, 2:30 pm IST". */
export const formatFacilityDateTime = (isoInstant: string, timeZone: string): string => {
    const formatter = new Intl.DateTimeFormat(LOCALE, {
        timeZone,
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZoneName: 'short',
    });

    return formatter.format(parseInstant(isoInstant));
};

/** Facility-local clock time only, for example "3:30 pm". */
export const formatFacilityTime = (isoInstant: string, timeZone: string): string => {
    const formatter = new Intl.DateTimeFormat(LOCALE, {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    });

    return formatter.format(parseInstant(isoInstant));
};

/** Whole minutes as "45 min", "2 h" or "2 h 5 min". */
export const formatDuration = (minutes: number): string => {
    if (!Number.isInteger(minutes) || minutes < 0) {
        throw new RangeError(
            `Duration must be a whole, non-negative number of minutes: ${minutes}`,
        );
    }

    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;

    if (hours === 0) {
        return `${rest} min`;
    }

    if (rest === 0) {
        return `${hours} h`;
    }

    return `${hours} h ${rest} min`;
};

/** Billing month "2026-11" as "November 2026". */
export const formatMonth = (month: string): string => {
    const match = MONTH_PATTERN.exec(month);

    if (match === null) {
        throw new RangeError(`Expected a month as yyyy-mm, received "${month}"`);
    }

    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const formatter = new Intl.DateTimeFormat(LOCALE, {
        timeZone: 'UTC',
        month: 'long',
        year: 'numeric',
    });

    return formatter.format(new Date(Date.UTC(year, monthIndex, 1)));
};

/** Adds whole minutes to an ISO instant and returns the result as an ISO instant. */
export const addMinutes = (isoInstant: string, minutes: number): string => {
    const shifted = parseInstant(isoInstant).getTime() + minutes * 60_000;
    return new Date(shifted).toISOString();
};
