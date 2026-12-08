import { TZDate } from '@date-fns/tz';
import { describe, expect, it } from 'vitest';

import {
    addCalendarDays,
    buildSlotGrid,
    isWithinBookingHorizon,
    localDateOf,
    localDayBounds,
    toUtcIso,
} from '../../src/shared/facility-time.js';

const IST = 'Asia/Kolkata';
const NEW_YORK = 'America/New_York';
const HOUR_MS = 60 * 60 * 1000;

const BHIWANDI_HOURS = { opensAt: '06:00', closesAt: '22:00', slotMinutes: 30 };
const EARLY_MORNING_HOURS = { opensAt: '00:00', closesAt: '04:00', slotMinutes: 30 };

describe('facility-local dates and UTC output', () => {
    it('always prints UTC with Z, even for a zoned TZDate whose own text carries +05:30', () => {
        const firstSlot = new TZDate(2026, 11, 9, 6, 0, IST);

        expect(firstSlot.toISOString()).toBe('2026-12-09T06:00:00.000+05:30');
        expect(toUtcIso(firstSlot)).toBe('2026-12-09T00:30:00.000Z');
    });

    it('rolls India to the next date at 18:30 UTC, not at UTC midnight', () => {
        expect(localDateOf(new Date('2026-12-08T18:29:59Z'), IST)).toBe('2026-12-08');
        expect(localDateOf(new Date('2026-12-08T18:30:00Z'), IST)).toBe('2026-12-09');
    });

    it('adds calendar days across month and year ends', () => {
        expect(addCalendarDays('2026-12-28', 6)).toBe('2027-01-03');
        expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
        expect(addCalendarDays('2026-03-08', 1)).toBe('2026-03-09');
    });
});

describe('localDayBounds', () => {
    it('gives a 24-hour Indian day starting at 18:30 UTC the evening before', () => {
        const day = localDayBounds('2026-12-09', IST);

        expect(day.start.toISOString()).toBe('2026-12-08T18:30:00.000Z');
        expect(day.end.getTime() - day.start.getTime()).toBe(24 * HOUR_MS);
    });

    it('gives 23 hours on the New York spring-forward day and 25 on the fall-back day', () => {
        const spring = localDayBounds('2026-03-08', NEW_YORK);
        const fall = localDayBounds('2026-11-01', NEW_YORK);

        expect(spring.end.getTime() - spring.start.getTime()).toBe(23 * HOUR_MS);
        expect(spring.end.toISOString()).toBe('2026-03-09T04:00:00.000Z');
        expect(fall.end.getTime() - fall.start.getTime()).toBe(25 * HOUR_MS);
        expect(fall.end.toISOString()).toBe('2026-11-02T05:00:00.000Z');
    });
});

describe('buildSlotGrid', () => {
    it('builds the 32 half-hour Bhiwandi slots from 06:00 to 21:30 local', () => {
        const slots = buildSlotGrid('2026-12-09', BHIWANDI_HOURS, IST);

        expect(slots).toHaveLength(32);
        expect(slots[0]).toEqual({ startsAt: '2026-12-09T00:30:00.000Z', localTime: '06:00' });
        expect(slots[31]).toEqual({ startsAt: '2026-12-09T16:00:00.000Z', localTime: '21:30' });
    });

    it('skips local times that do not exist on the spring-forward day', () => {
        const slots = buildSlotGrid('2026-03-08', EARLY_MORNING_HOURS, NEW_YORK);

        expect(slots.map((slot) => slot.localTime)).toEqual([
            '00:00',
            '00:30',
            '01:00',
            '01:30',
            '03:00',
            '03:30',
        ]);
        expect(slots[4]?.startsAt).toBe('2026-03-08T07:00:00.000Z');
        expect(new Set(slots.map((slot) => slot.startsAt)).size).toBe(slots.length);
    });

    it('lists the repeated fall-back hour once, at its first occurrence', () => {
        const slots = buildSlotGrid('2026-11-01', EARLY_MORNING_HOURS, NEW_YORK);
        const byLocalTime = new Map(slots.map((slot) => [slot.localTime, slot.startsAt]));

        expect(slots).toHaveLength(8);
        expect(byLocalTime.get('01:30')).toBe('2026-11-01T05:30:00.000Z');
        expect(byLocalTime.get('02:00')).toBe('2026-11-01T07:00:00.000Z');
    });
});

describe('isWithinBookingHorizon', () => {
    it('allows today through horizon - 1 days ahead and nothing in the past', () => {
        expect(isWithinBookingHorizon('2026-12-08', '2026-12-08', 7)).toBe(true);
        expect(isWithinBookingHorizon('2026-12-14', '2026-12-08', 7)).toBe(true);
        expect(isWithinBookingHorizon('2026-12-15', '2026-12-08', 7)).toBe(false);
        expect(isWithinBookingHorizon('2026-12-07', '2026-12-08', 7)).toBe(false);
    });

    it('crosses a year end on the 30-day Pro horizon', () => {
        expect(isWithinBookingHorizon('2027-01-26', '2026-12-28', 30)).toBe(true);
        expect(isWithinBookingHorizon('2027-01-27', '2026-12-28', 30)).toBe(false);
    });
});
