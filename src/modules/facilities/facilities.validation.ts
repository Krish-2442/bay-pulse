import { z } from 'zod';

import { AppointmentStatus, DoorType } from '../../generated/prisma/enums.js';
import { idSchema, localDateSchema, timestampSchema } from '../../http/openapi/common.openapi.js';

interface OperatingHours {
    opensAt?: string;
    closesAt?: string;
    slotMinutes?: number;
}

// PostgreSQL INTEGER ceiling: a larger amount would fail with 22003 instead of a clean 400.
const MAX_PAISE = 2_147_483_647;

// Shape rule keeps the stored text in standard capitalisation (Asia/Kolkata, not asia/kolkata).
const TIME_ZONE_SHAPE = /^[A-Z][A-Za-z0-9_+-]*(\/[A-Z][A-Za-z0-9_+-]*){0,2}$/;

// Mirrors facilities_booking_code_format_check.
const BOOKING_CODE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

// Mirrors dock_doors_code_format_check.
const DOOR_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,9}$/;

// Whole minutes only: the API never accepts seconds, which covers half of the slot grid check.
const CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// supportedValuesOf('timeZone') lists only ICU canonical names (Asia/Calcutta, not Asia/Kolkata),
// so a zone counts as valid exactly when Intl can format dates in it.
export const isValidTimeZone = (value: string): boolean => {
    try {
        const formatter = new Intl.DateTimeFormat('en-US', { timeZone: value });
        return formatter.resolvedOptions().timeZone.length > 0;
    } catch {
        return false;
    }
};

const toMinutesOfDay = (clockTime: string): number => {
    const hours = Number(clockTime.slice(0, 2));
    const minutes = Number(clockTime.slice(3, 5));

    return hours * 60 + minutes;
};

// Mirrors facilities_operating_hours_check. An update that omits either time skips it; the
// database re-checks the merged row.
const closesAfterOpening = (value: OperatingHours): boolean => {
    if (value.opensAt === undefined || value.closesAt === undefined) {
        return true;
    }

    return toMinutesOfDay(value.closesAt) > toMinutesOfDay(value.opensAt);
};

// Mirrors facilities_slot_grid_check: the open span must split into whole slots.
const fitsSlotGrid = (value: OperatingHours): boolean => {
    if (
        value.opensAt === undefined ||
        value.closesAt === undefined ||
        value.slotMinutes === undefined
    ) {
        return true;
    }

    const openMinutes = toMinutesOfDay(value.closesAt) - toMinutesOfDay(value.opensAt);

    if (openMinutes <= 0) {
        return true;
    }

    return openMinutes % value.slotMinutes === 0;
};

export const timeZoneSchema = z
    .string()
    .max(64)
    .regex(TIME_ZONE_SHAPE, 'Use an IANA time zone name such as Asia/Kolkata')
    .refine(isValidTimeZone, 'Unknown IANA time zone')
    .meta({ description: 'IANA time zone of the facility', example: 'Asia/Kolkata' });

export const clockTimeSchema = z
    .string()
    .regex(CLOCK_TIME_PATTERN, 'Use 24-hour HH:MM')
    .meta({ description: 'Facility-local wall-clock time (24-hour HH:MM)', example: '06:00' });

export const bookingCodeSchema = z
    .string()
    .trim()
    .toUpperCase()
    .regex(BOOKING_CODE_PATTERN, 'Booking codes look like BHW1-7KQ2')
    .meta({ description: 'Facility booking code shared with carriers', example: 'BHW1-7KQ2' });

export const doorCodeSchema = z
    .string()
    .trim()
    .toUpperCase()
    .regex(DOOR_CODE_PATTERN, 'Use A-Z, 0-9 and -, up to 10 characters')
    .meta({ example: 'D-07' });

export const paiseSchema = z
    .int()
    .min(0)
    .max(MAX_PAISE)
    .meta({ description: 'Amount in paise (1 INR = 100 paise)', example: 150000 });

const facilityNameSchema = z.string().trim().min(2).max(120).meta({ example: 'Bhiwandi DC-1' });

// Every bound below mirrors a facilities_*_check constraint in the init migration.
const facilitySettingsShape = {
    name: facilityNameSchema,
    timezone: timeZoneSchema,
    opensAt: clockTimeSchema,
    closesAt: clockTimeSchema,
    slotMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
    maxSlotsPerBooking: z.int().min(1).max(8),
    graceMinutes: z.int().min(0).max(120),
    freeMinutes: z.int().min(0).max(1440),
    lateCancelWindowMinutes: z.int().min(0).max(2880),
    maxDailyAppointments: z.int().min(1).max(2000),
    detentionBlockPaise: paiseSchema,
    lumperPalletPaise: paiseSchema,
    noShowFeePaise: paiseSchema,
    lateCancelFeePaise: paiseSchema,
};

const closingTimeRule = { path: ['closesAt'], error: 'closesAt must be later than opensAt' };
const slotGridRule = {
    path: ['closesAt'],
    error: 'The open span must divide evenly into slots of slotMinutes',
};

export const createFacilityBodySchema = z
    .strictObject(facilitySettingsShape)
    .refine(closesAfterOpening, closingTimeRule)
    .refine(fitsSlotGrid, slotGridRule)
    .meta({ id: 'CreateFacilityRequest' });

export const updateFacilityBodySchema = z
    .strictObject(facilitySettingsShape)
    .partial()
    .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change')
    .refine(closesAfterOpening, closingTimeRule)
    .refine(fitsSlotGrid, slotGridRule)
    .meta({ id: 'UpdateFacilityRequest' });

export const facilityParamsSchema = z.strictObject({
    fid: idSchema,
});

export const doorParamsSchema = z.strictObject({
    fid: idSchema,
    doorId: idSchema,
});

export const createDoorBodySchema = z
    .strictObject({
        code: doorCodeSchema,
        doorType: z.enum(DoorType),
    })
    .meta({ id: 'CreateDoorRequest' });

export const updateDoorBodySchema = z
    .strictObject({
        code: doorCodeSchema.optional(),
        isActive: z.boolean().optional(),
    })
    .refine((value) => Object.keys(value).length > 0, 'Send at least one field to change')
    .meta({ id: 'UpdateDoorRequest' });

export const facilityLookupQuerySchema = z.strictObject({
    code: bookingCodeSchema,
});

export const availabilityQuerySchema = z.strictObject({
    date: localDateSchema,
    doorType: z.enum(DoorType),
});

export const boardQuerySchema = z.strictObject({
    date: localDateSchema,
});

export const facilitySchema = z
    .strictObject({
        id: idSchema,
        bookingCode: z.string().meta({ example: 'BHW1-7KQ2' }),
        ...facilitySettingsShape,
        createdAt: timestampSchema,
    })
    .meta({ id: 'Facility' });

export const facilityListSchema = z
    .strictObject({
        items: z.array(facilitySchema),
    })
    .meta({ id: 'FacilityList' });

export const doorSchema = z
    .strictObject({
        id: idSchema,
        facilityId: idSchema,
        code: z.string().meta({ example: 'D-07' }),
        doorType: z.enum(DoorType),
        isActive: z.boolean(),
    })
    .meta({ id: 'Door' });

export const doorListSchema = z
    .strictObject({
        items: z.array(doorSchema),
    })
    .meta({ id: 'DoorList' });

export const facilityLookupSchema = z
    .strictObject({
        id: idSchema,
        name: z.string(),
        operatorOrgId: idSchema,
        operatorName: z.string(),
        timezone: z.string(),
        opensAt: z.string(),
        closesAt: z.string(),
        slotMinutes: z.int(),
        maxSlotsPerBooking: z.int(),
        graceMinutes: z.int(),
        lateCancelWindowMinutes: z.int(),
        noShowFeePaise: z.int(),
        lateCancelFeePaise: z.int(),
        bookingHorizonDays: z.int().meta({ description: '7 on the Free plan, 30 on Pro' }),
    })
    .meta({ id: 'FacilityLookup' });

export const availabilitySlotSchema = z
    .strictObject({
        startsAt: timestampSchema,
        localTime: z.string().meta({ example: '09:30' }),
        freeDoors: z.int().min(0).meta({ description: 'Active doors of this type still free' }),
    })
    .meta({ id: 'AvailabilitySlot' });

export const availabilitySchema = z
    .strictObject({
        facilityId: idSchema,
        date: z.string().meta({ example: '2026-12-09' }),
        doorType: z.enum(DoorType),
        timezone: z.string(),
        slotMinutes: z.int(),
        slots: z.array(availabilitySlotSchema),
    })
    .meta({ id: 'Availability', description: 'Free-door counts only; never carrier names' });

export const boardAppointmentSchema = z
    .strictObject({
        id: idSchema,
        dockDoorId: idSchema,
        carrierOrgId: idSchema,
        carrierName: z.string(),
        loadReference: z.string(),
        palletCount: z.int(),
        status: z.enum(AppointmentStatus),
        isWalkIn: z.boolean(),
        startsAt: timestampSchema,
        endsAt: timestampSchema,
        checkedInAt: timestampSchema.nullable(),
        detentionStartsAt: timestampSchema.nullable().meta({
            description: 'Clock start + free minutes; null before check-in',
        }),
    })
    .meta({ id: 'BoardAppointment' });

export const boardDoorSchema = z
    .strictObject({
        id: idSchema,
        code: z.string(),
        doorType: z.enum(DoorType),
        isActive: z.boolean(),
        appointments: z.array(boardAppointmentSchema),
    })
    .meta({ id: 'BoardDoor' });

export const yardBoardSchema = z
    .strictObject({
        facilityId: idSchema,
        date: z.string().meta({ example: '2026-12-09' }),
        timezone: z.string(),
        generatedAt: timestampSchema,
        doors: z.array(boardDoorSchema),
        yardQueue: z.array(boardAppointmentSchema).meta({
            description: 'Checked-in trucks waiting for a door, oldest check-in first',
        }),
    })
    .meta({ id: 'YardBoard' });

export type CreateFacilityBody = z.infer<typeof createFacilityBodySchema>;
export type UpdateFacilityBody = z.infer<typeof updateFacilityBodySchema>;
export type FacilityParams = z.infer<typeof facilityParamsSchema>;
export type DoorParams = z.infer<typeof doorParamsSchema>;
export type CreateDoorBody = z.infer<typeof createDoorBodySchema>;
export type UpdateDoorBody = z.infer<typeof updateDoorBodySchema>;
export type FacilityLookupQuery = z.infer<typeof facilityLookupQuerySchema>;
export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;
export type BoardQuery = z.infer<typeof boardQuerySchema>;
export type Facility = z.infer<typeof facilitySchema>;
export type FacilityList = z.infer<typeof facilityListSchema>;
export type Door = z.infer<typeof doorSchema>;
export type DoorList = z.infer<typeof doorListSchema>;
export type FacilityLookup = z.infer<typeof facilityLookupSchema>;
export type Availability = z.infer<typeof availabilitySchema>;
export type YardBoard = z.infer<typeof yardBoardSchema>;
