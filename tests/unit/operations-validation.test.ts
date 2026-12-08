import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { idempotencyKeyHeaderSchema } from '../../src/http/openapi/common.openapi.js';
import {
    createAppointmentBodySchema,
    listAppointmentsQuerySchema,
    loadReferenceSchema,
    updatePalletsBodySchema,
} from '../../src/modules/appointments/appointments.validation.js';
import {
    createDoorBodySchema,
    createFacilityBodySchema,
    facilityLookupQuerySchema,
    isValidTimeZone,
    timeZoneSchema,
    updateFacilityBodySchema,
} from '../../src/modules/facilities/facilities.validation.js';
import { ledgerQuerySchema } from '../../src/modules/ledger/ledger.validation.js';

interface FieldBoundary {
    constraint: string;
    field: string;
    accepted: unknown[];
    rejected: unknown[];
}

const MAX_INT4 = 2_147_483_647;

const validFacility = {
    name: 'Bhiwandi DC-1',
    timezone: 'Asia/Kolkata',
    opensAt: '06:00',
    closesAt: '22:00',
    slotMinutes: 30,
    maxSlotsPerBooking: 4,
    graceMinutes: 30,
    freeMinutes: 120,
    lateCancelWindowMinutes: 240,
    maxDailyAppointments: 200,
    detentionBlockPaise: 50_000,
    lumperPalletPaise: 2_500,
    noShowFeePaise: 150_000,
    lateCancelFeePaise: 75_000,
};

const validBooking = {
    startsAt: '2026-12-09T04:00:00.000Z',
    doorType: 'DRY',
    slotCount: 2,
    palletCount: 18,
    loadReference: 'PO-48213',
};

const issuePaths = (schema: z.ZodType, value: unknown): string[] => {
    const result = schema.safeParse(value);

    if (result.success) {
        return [];
    }

    return result.error.issues.map((issue) => issue.path.join('.'));
};

// One row per facilities CHECK constraint that bounds a single column.
const facilityBoundaries: FieldBoundary[] = [
    {
        constraint: 'facilities_slot_minutes_check',
        field: 'slotMinutes',
        accepted: [15, 30, 60],
        rejected: [0, 45, 90],
    },
    {
        constraint: 'facilities_max_slots_per_booking_check',
        field: 'maxSlotsPerBooking',
        accepted: [1, 8],
        rejected: [0, 9],
    },
    {
        constraint: 'facilities_grace_minutes_check',
        field: 'graceMinutes',
        accepted: [0, 120],
        rejected: [-1, 121],
    },
    {
        constraint: 'facilities_free_minutes_check',
        field: 'freeMinutes',
        accepted: [0, 1440],
        rejected: [-1, 1441],
    },
    {
        constraint: 'facilities_late_cancel_window_check',
        field: 'lateCancelWindowMinutes',
        accepted: [0, 2880],
        rejected: [-1, 2881],
    },
    {
        constraint: 'facilities_max_daily_appointments_check',
        field: 'maxDailyAppointments',
        accepted: [1, 2000],
        rejected: [0, 2001],
    },
    {
        constraint: 'facilities_fees_non_negative_check',
        field: 'detentionBlockPaise',
        accepted: [0, MAX_INT4],
        rejected: [-1, 1.5, MAX_INT4 + 1],
    },
    {
        constraint: 'facilities_fees_non_negative_check',
        field: 'lumperPalletPaise',
        accepted: [0],
        rejected: [-1],
    },
    {
        constraint: 'facilities_fees_non_negative_check',
        field: 'noShowFeePaise',
        accepted: [0],
        rejected: [-1],
    },
    {
        constraint: 'facilities_fees_non_negative_check',
        field: 'lateCancelFeePaise',
        accepted: [0],
        rejected: [-1],
    },
];

describe('facility settings mirror the facilities CHECK constraints', () => {
    it('accepts the seeded Bhiwandi DC-1 settings', () => {
        expect(issuePaths(createFacilityBodySchema, validFacility)).toEqual([]);
    });

    it.each(facilityBoundaries)('$constraint bounds $field', ({ field, accepted, rejected }) => {
        for (const value of accepted) {
            const facility = { ...validFacility, [field]: value };
            const paths = issuePaths(createFacilityBodySchema, facility);

            expect(paths, `${field}=${value}`).toEqual([]);
        }

        for (const value of rejected) {
            const facility = { ...validFacility, [field]: value };
            const paths = issuePaths(createFacilityBodySchema, facility);

            expect(paths, `${field}=${value}`).toContain(field);
        }
    });

    it('facilities_operating_hours_check: closing must come after opening', () => {
        const sameTime = { ...validFacility, closesAt: '06:00' };
        const before = { ...validFacility, closesAt: '05:30' };

        expect(issuePaths(createFacilityBodySchema, sameTime)).toEqual(['closesAt']);
        expect(issuePaths(createFacilityBodySchema, before)).toEqual(['closesAt']);
    });

    it('facilities_slot_grid_check: whole minutes and a span that splits into whole slots', () => {
        const ragged = { ...validFacility, closesAt: '22:10' };
        const withSeconds = { ...validFacility, opensAt: '06:00:30' };
        const hourly = { ...validFacility, opensAt: '06:30', closesAt: '21:30', slotMinutes: 60 };

        expect(issuePaths(createFacilityBodySchema, ragged)).toEqual(['closesAt']);
        expect(issuePaths(createFacilityBodySchema, withSeconds)).toContain('opensAt');
        expect(issuePaths(createFacilityBodySchema, hourly)).toEqual([]);
    });
});

describe('facility updates', () => {
    it('needs at least one field and still rejects unknown ones', () => {
        const unknownField = { bookingCode: 'AAAA-BBBB' };

        expect(updateFacilityBodySchema.safeParse({}).success).toBe(false);
        expect(updateFacilityBodySchema.safeParse(unknownField).success).toBe(false);
    });

    it('checks hours that arrive together and leaves single fields to the database', () => {
        const reversed = { opensAt: '10:00', closesAt: '09:00' };

        expect(issuePaths(updateFacilityBodySchema, reversed)).toEqual(['closesAt']);
        expect(issuePaths(updateFacilityBodySchema, { slotMinutes: 60 })).toEqual([]);
    });
});

describe('IANA time zones', () => {
    it('accepts canonical names, ICU aliases and multi-part names', () => {
        const zones = [
            'Asia/Kolkata',
            'Asia/Calcutta',
            'UTC',
            'Etc/GMT+5',
            'America/Port-au-Prince',
            'America/Argentina/Buenos_Aires',
        ];

        for (const zone of zones) {
            expect(timeZoneSchema.safeParse(zone).success, zone).toBe(true);
        }
    });

    it('rejects unknown zones and non-standard spellings', () => {
        const zones = ['Mars/Base', 'asia/kolkata', 'Asia/Kolkata ', '+05:30', ''];

        for (const zone of zones) {
            expect(timeZoneSchema.safeParse(zone).success, zone).toBe(false);
        }
    });

    it('relies on Intl for existence and on the shape rule for spelling', () => {
        expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
        expect(isValidTimeZone('Mars/Base')).toBe(false);
        // Intl resolves any letter case, so only the shape rule keeps stored names tidy.
        expect(isValidTimeZone('asia/kolkata')).toBe(true);
    });
});

describe('booking codes and door codes', () => {
    it('facilities_booking_code_format_check: normalizes case, then enforces XXXX-XXXX', () => {
        const parsed = facilityLookupQuerySchema.parse({ code: ' bhw1-7kq2 ' });

        expect(parsed.code).toBe('BHW1-7KQ2');

        for (const code of ['BHW17KQ2', 'BHW1-7KQ', 'BHW1_7KQ2', 'BHW1-7KQ22']) {
            expect(facilityLookupQuerySchema.safeParse({ code }).success, code).toBe(false);
        }
    });

    it('dock_doors_code_format_check: 1-10 characters, letter or digit first', () => {
        const parsed = createDoorBodySchema.parse({ code: ' d-07 ', doorType: 'REEFER' });

        expect(parsed.code).toBe('D-07');

        for (const code of ['A', '1234567890']) {
            const result = createDoorBodySchema.safeParse({ code, doorType: 'DRY' });

            expect(result.success, code).toBe(true);
        }

        for (const code of ['', '-D07', 'D 07', '12345678901']) {
            const result = createDoorBodySchema.safeParse({ code, doorType: 'DRY' });

            expect(result.success, code).toBe(false);
        }
    });
});

describe('appointment bodies mirror the appointments CHECK constraints', () => {
    it('appointments_pallet_count_check: 1-99 whole pallets on booking and correction', () => {
        for (const palletCount of [1, 99]) {
            const booking = { ...validBooking, palletCount };

            expect(issuePaths(createAppointmentBodySchema, booking)).toEqual([]);
            expect(updatePalletsBodySchema.safeParse({ palletCount }).success).toBe(true);
        }

        for (const palletCount of [0, 100, 1.5]) {
            const booking = { ...validBooking, palletCount };

            expect(issuePaths(createAppointmentBodySchema, booking)).toEqual(['palletCount']);
            expect(updatePalletsBodySchema.safeParse({ palletCount }).success).toBe(false);
        }
    });

    it('appointments_time_order_check: at least one slot, so ends_at is after starts_at', () => {
        for (const slotCount of [1, 8]) {
            const booking = { ...validBooking, slotCount };

            expect(issuePaths(createAppointmentBodySchema, booking)).toEqual([]);
        }

        for (const slotCount of [0, 9, -1]) {
            const booking = { ...validBooking, slotCount };

            expect(issuePaths(createAppointmentBodySchema, booking)).toEqual(['slotCount']);
        }
    });

    it('takes UTC instants only, so the server never guesses an offset', () => {
        const withOffset = { ...validBooking, startsAt: '2026-12-09T09:30:00+05:30' };

        expect(issuePaths(createAppointmentBodySchema, withOffset)).toEqual(['startsAt']);
    });

    it('trims load references and refuses control characters and overflow', () => {
        expect(loadReferenceSchema.parse('  PO-48213  ')).toBe('PO-48213');
        expect(loadReferenceSchema.safeParse('PO\n48213').success).toBe(false);
        expect(loadReferenceSchema.safeParse('X'.repeat(41)).success).toBe(false);
        expect(loadReferenceSchema.safeParse('   ').success).toBe(false);
    });
});

describe('list queries', () => {
    it('coerce the page size and reject a reversed date range on the `to` field', () => {
        const parsed = listAppointmentsQuerySchema.parse({ limit: '10', from: '2026-12-01' });
        const reversed = { from: '2026-12-09', to: '2026-12-01' };

        expect(parsed.limit).toBe(10);
        expect(issuePaths(listAppointmentsQuerySchema, reversed)).toEqual(['to']);
        expect(issuePaths(ledgerQuerySchema, reversed)).toEqual(['to']);
        expect(issuePaths(ledgerQuerySchema, { from: '2026-13-01' })).toEqual(['from']);
    });
});

describe('Idempotency-Key header', () => {
    it('matches the middleware rule: 16-128 characters of A-Z a-z 0-9 _ -', () => {
        const accepts = (key: string): boolean => {
            return idempotencyKeyHeaderSchema.safeParse({ 'Idempotency-Key': key }).success;
        };

        expect(accepts('0b9f6c1e-3d4a-4c7e-9a51-2f6d8e7b4c10')).toBe(true);
        expect(accepts('a'.repeat(16))).toBe(true);
        expect(accepts('a'.repeat(128))).toBe(true);
        expect(accepts('a'.repeat(15))).toBe(false);
        expect(accepts('a'.repeat(129))).toBe(false);
        expect(accepts('has spaces in the key')).toBe(false);
    });
});
