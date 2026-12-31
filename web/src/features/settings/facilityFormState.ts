import { paiseToRupeeText, rupeeTextToPaise } from '../../components/CurrencyInput';
import type { components } from '../../lib/apiSchema';
import { clockToMinutes } from '../yard-board/facilityTime';
import type { Facility } from './facilityQueries';

export type FacilityBody = components['schemas']['CreateFacilityRequest'];
export type FacilityPatch = components['schemas']['UpdateFacilityRequest'];
type SlotMinutes = FacilityBody['slotMinutes'];

// Field names match the API body, so server validation issues land on the right input
export interface FacilityFormValues {
    name: string;
    timezone: string;
    opensAt: string;
    closesAt: string;
    slotMinutes: string;
    maxSlotsPerBooking: string;
    graceMinutes: string;
    freeMinutes: string;
    lateCancelWindowMinutes: string;
    maxDailyAppointments: string;
    // The four money fields hold rupee text on screen; buildFacilityBody turns them into integer paise
    detentionBlockPaise: string;
    lumperPalletPaise: string;
    noShowFeePaise: string;
    lateCancelFeePaise: string;
}

export type FacilityField = keyof FacilityFormValues;
export type FacilityFormErrors = Partial<Record<FacilityField, string>>;

type CountField =
    | 'maxSlotsPerBooking'
    | 'graceMinutes'
    | 'freeMinutes'
    | 'lateCancelWindowMinutes'
    | 'maxDailyAppointments';

type MoneyField =
    'detentionBlockPaise' | 'lumperPalletPaise' | 'noShowFeePaise' | 'lateCancelFeePaise';

interface CountRule {
    field: CountField;
    min: number;
    max: number;
}

export interface FacilityFormResult {
    body: FacilityBody | null;
    errors: FacilityFormErrors;
}

export const SLOT_MINUTE_OPTIONS: SlotMinutes[] = [15, 30, 60];

// Same bounds as the facilities_*_check constraints, so most mistakes never reach the API
const COUNT_RULES: CountRule[] = [
    { field: 'maxSlotsPerBooking', min: 1, max: 8 },
    { field: 'graceMinutes', min: 0, max: 120 },
    { field: 'freeMinutes', min: 0, max: 1440 },
    { field: 'lateCancelWindowMinutes', min: 0, max: 2880 },
    { field: 'maxDailyAppointments', min: 1, max: 2000 },
];

const MONEY_FIELDS: MoneyField[] = [
    'detentionBlockPaise',
    'lumperPalletPaise',
    'noShowFeePaise',
    'lateCancelFeePaise',
];

const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const WHOLE_NUMBER_PATTERN = /^\d+$/;

export const NEW_FACILITY_VALUES: FacilityFormValues = {
    name: '',
    timezone: 'Asia/Kolkata',
    opensAt: '06:00',
    closesAt: '22:00',
    slotMinutes: '30',
    maxSlotsPerBooking: '4',
    graceMinutes: '15',
    freeMinutes: '120',
    lateCancelWindowMinutes: '120',
    maxDailyAppointments: '200',
    detentionBlockPaise: '500.00',
    lumperPalletPaise: '25.00',
    noShowFeePaise: '1500.00',
    lateCancelFeePaise: '750.00',
};

export function valuesFromFacility(facility: Facility): FacilityFormValues {
    return {
        name: facility.name,
        timezone: facility.timezone,
        opensAt: facility.opensAt,
        closesAt: facility.closesAt,
        slotMinutes: String(facility.slotMinutes),
        maxSlotsPerBooking: String(facility.maxSlotsPerBooking),
        graceMinutes: String(facility.graceMinutes),
        freeMinutes: String(facility.freeMinutes),
        lateCancelWindowMinutes: String(facility.lateCancelWindowMinutes),
        maxDailyAppointments: String(facility.maxDailyAppointments),
        detentionBlockPaise: paiseToRupeeText(facility.detentionBlockPaise),
        lumperPalletPaise: paiseToRupeeText(facility.lumperPalletPaise),
        noShowFeePaise: paiseToRupeeText(facility.noShowFeePaise),
        lateCancelFeePaise: paiseToRupeeText(facility.lateCancelFeePaise),
    };
}

function isValidTimeZone(timeZone: string): boolean {
    try {
        // Intl throws a RangeError for an unknown zone; the API runs the same probe
        return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone !== '';
    } catch {
        return false;
    }
}

function checkHours(values: FacilityFormValues, errors: FacilityFormErrors): SlotMinutes | null {
    if (!CLOCK_PATTERN.test(values.opensAt)) {
        errors.opensAt = 'Use 24-hour HH:MM.';
    }

    if (!CLOCK_PATTERN.test(values.closesAt)) {
        errors.closesAt = 'Use 24-hour HH:MM.';
    }

    const slotMinutes = SLOT_MINUTE_OPTIONS.find((option) => String(option) === values.slotMinutes);

    if (slotMinutes === undefined) {
        errors.slotMinutes = 'Pick 15, 30 or 60 minutes.';
        return null;
    }

    if (errors.opensAt !== undefined || errors.closesAt !== undefined) {
        return slotMinutes;
    }

    const openSpan = clockToMinutes(values.closesAt) - clockToMinutes(values.opensAt);

    if (openSpan <= 0) {
        errors.closesAt = 'Closing time must be after opening time.';
    } else if (openSpan % slotMinutes !== 0) {
        errors.closesAt = `Opening hours must divide into whole ${slotMinutes}-minute slots.`;
    }

    return slotMinutes;
}

/** Validates the form like the database CHECK constraints do and builds the API body. */
export function buildFacilityBody(values: FacilityFormValues): FacilityFormResult {
    const errors: FacilityFormErrors = {};
    const name = values.name.trim();
    const timezone = values.timezone.trim();

    if (name.length === 0 || name.length > 120) {
        errors.name = 'Enter a name of 1 to 120 characters.';
    }

    if (!isValidTimeZone(timezone)) {
        errors.timezone = 'Use an IANA time zone such as Asia/Kolkata.';
    }

    const slotMinutes = checkHours(values, errors);

    const counts: Record<CountField, number> = {
        maxSlotsPerBooking: 0,
        graceMinutes: 0,
        freeMinutes: 0,
        lateCancelWindowMinutes: 0,
        maxDailyAppointments: 0,
    };

    for (const rule of COUNT_RULES) {
        const text = values[rule.field].trim();
        const value = Number(text);

        if (!WHOLE_NUMBER_PATTERN.test(text) || value < rule.min || value > rule.max) {
            errors[rule.field] = `Enter a whole number from ${rule.min} to ${rule.max}.`;
        } else {
            counts[rule.field] = value;
        }
    }

    const money: Record<MoneyField, number> = {
        detentionBlockPaise: 0,
        lumperPalletPaise: 0,
        noShowFeePaise: 0,
        lateCancelFeePaise: 0,
    };

    for (const field of MONEY_FIELDS) {
        const paise = rupeeTextToPaise(values[field]);

        if (paise === null) {
            errors[field] = 'Enter rupees with at most 2 decimals, for example 1500.00.';
        } else {
            money[field] = paise;
        }
    }

    if (slotMinutes === null || Object.keys(errors).length > 0) {
        return { body: null, errors };
    }

    const body: FacilityBody = {
        name,
        timezone,
        opensAt: values.opensAt,
        closesAt: values.closesAt,
        slotMinutes,
        ...counts,
        ...money,
    };

    return { body, errors };
}

export function changedFacilityFields(original: FacilityBody, edited: FacilityBody): FacilityPatch {
    const changes: FacilityPatch = {};

    for (const field of Object.keys(edited) as FacilityField[]) {
        if (edited[field] !== original[field]) {
            Object.assign(changes, { [field]: edited[field] });
        }
    }

    return changes;
}
