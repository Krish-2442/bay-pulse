export type DoorType = 'DRY' | 'REEFER';

export type ChargeKind =
    'LUMPER' | 'DETENTION' | 'NO_SHOW_FEE' | 'LATE_CANCEL_FEE' | 'FEE_WAIVER' | 'PAYMENT';

export type DocumentInputReason =
    | 'INVALID_PAISE'
    | 'INVALID_NUMBER'
    | 'INVALID_INSTANT'
    | 'INVALID_APP_ORIGIN'
    | 'INVALID_APPOINTMENT_ID'
    | 'UNBALANCED_STATEMENT';

/** Thrown before any PDF byte exists when the document data cannot be printed truthfully. */
export class DocumentInputError extends Error {
    readonly reason: DocumentInputReason;

    constructor(reason: DocumentInputReason, message: string) {
        super(message);
        this.name = 'DocumentInputError';
        this.reason = reason;
    }
}

export const CHARGE_LABELS: Record<ChargeKind, string> = {
    LUMPER: 'Lumper (unloading)',
    DETENTION: 'Detention credit',
    NO_SHOW_FEE: 'No-show fee',
    LATE_CANCEL_FEE: 'Late cancellation fee',
    FEE_WAIVER: 'Fee waiver',
    PAYMENT: 'Payment received',
};

export const DOOR_TYPE_LABELS: Record<DoorType, string> = {
    DRY: 'Dry',
    REEFER: 'Reefer (cold chain)',
};

const LOCALE = 'en-IN';

const RUPEE_GROUPING = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

// Look-alikes are folded to plain ASCII first, so names print the same in every PDF reader
const ASCII_REPLACEMENTS: Array<[RegExp, string]> = [
    [/₹\s*/g, 'INR '],
    [/[‘’‚‛′]/g, "'"],
    [/[“”„‟″]/g, '"'],
    [/[‐-―−]/g, '-'],
    [/…/g, '...'],
    [/[\u00A0\u2000-\u200A\u202F\u205F\u3000\t\r\n]/g, ' '],
    [/[\u200B-\u200D\u2060\uFEFF]/g, ''],
];

// WinAnsiEncoding bytes 0x80-0x9F hold these characters instead of Latin-1 control codes
const WIN_ANSI_EXTRAS = new Set([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ']);

const COMBINING_MARKS = /\p{M}/gu;

const isWinAnsi = (char: string): boolean => {
    const code = char.codePointAt(0) ?? 0;

    if (code >= 0x20 && code <= 0x7e) {
        return true;
    }

    if (code >= 0xa0 && code <= 0xff) {
        return true;
    }

    return WIN_ANSI_EXTRAS.has(char);
};

/**
 * Makes any text printable with PDFKit's built-in fonts (WinAnsiEncoding).
 * Without this, a character such as the rupee sign is silently written as raw bytes and prints as "¹".
 */
export const sanitizePdfText = (value: string): string => {
    let text = value;

    for (const [pattern, replacement] of ASCII_REPLACEMENTS) {
        text = text.replace(pattern, replacement);
    }

    let result = '';

    for (const char of text) {
        if (isWinAnsi(char)) {
            result += char;
            continue;
        }

        // "ś" decomposes to "s" + accent, so accented names keep their letters instead of turning into "?"
        const base = char.normalize('NFKD').replace(COMBINING_MARKS, '');

        if (base === '') {
            continue;
        }

        result += [...base].every(isWinAnsi) ? base : '?';
    }

    return result;
};

export const assertPaise = (value: number, field: string): void => {
    if (!Number.isSafeInteger(value)) {
        throw new DocumentInputError(
            'INVALID_PAISE',
            `${field} must be a whole number of paise, received ${value}`,
        );
    }
};

export const assertWholeNumber = (value: number, field: string, minimum: number): void => {
    if (!Number.isSafeInteger(value) || value < minimum) {
        throw new DocumentInputError(
            'INVALID_NUMBER',
            `${field} must be a whole number of at least ${minimum}, received ${value}`,
        );
    }
};

export const parseInstant = (isoInstant: string, field: string): Date => {
    const instant = new Date(isoInstant);

    if (Number.isNaN(instant.getTime())) {
        throw new DocumentInputError(
            'INVALID_INSTANT',
            `${field} must be an ISO 8601 instant, received "${isoInstant}"`,
        );
    }

    return instant;
};

/**
 * Integer paise as "INR 1,23,456.78" (credits as "-INR 500.00").
 * Rupees and paise are split with integer arithmetic, so no floating-point value is ever formatted.
 */
export const formatInrFromPaise = (paise: number): string => {
    assertPaise(paise, 'amount');

    const absolute = Math.abs(paise);
    const fraction = absolute % 100;
    const rupees = (absolute - fraction) / 100;
    const sign = paise < 0 ? '-' : '';

    return `${sign}INR ${RUPEE_GROUPING.format(rupees)}.${String(fraction).padStart(2, '0')}`;
};

/** Compact facility-local date and 24-hour time for table cells, for example "03 Nov, 14:30". */
export const formatShortDateTime = (isoInstant: string, timeZone: string): string => {
    const formatter = new Intl.DateTimeFormat(LOCALE, {
        timeZone,
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    });

    return sanitizePdfText(formatter.format(parseInstant(isoInstant, 'instant')));
};
