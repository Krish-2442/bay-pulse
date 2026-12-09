import { describe, expect, it } from 'vitest';

import {
    assertBookingNotice,
    assertWithinHorizon,
    currentSlotStart,
    isInsideLateCancelWindow,
    isPastGracePeriod,
    resolveSlotRange,
    type SlotPolicy,
} from '../../src/modules/appointments/booking-rules.js';
import {
    assertCanCancel,
    assertCanReschedule,
    canTransition,
} from '../../src/modules/appointments/state-machine.js';
import { AppError } from '../../src/shared/app-error.js';

const BHIWANDI: SlotPolicy = {
    opensAt: '06:00',
    closesAt: '22:00',
    slotMinutes: 30,
    timezone: 'Asia/Kolkata',
    maxSlotsPerBooking: 4,
};

const NEW_YORK_NIGHT: SlotPolicy = {
    opensAt: '00:00',
    closesAt: '04:00',
    slotMinutes: 30,
    timezone: 'America/New_York',
    maxSlotsPerBooking: 4,
};

const utc = (iso: string): Date => new Date(iso);

const errorOf = (action: () => unknown): AppError => {
    try {
        action();
    } catch (error) {
        if (error instanceof AppError) {
            return error;
        }

        throw error;
    }

    throw new Error('Expected an AppError');
};

describe('resolveSlotRange', () => {
    it('accepts a grid slot and computes endsAt from the slot count', () => {
        // 10:00 in Bhiwandi is 04:30 UTC.
        const range = resolveSlotRange(BHIWANDI, utc('2026-12-10T04:30:00Z'), 2);

        expect(range).toEqual({
            startsAt: utc('2026-12-10T04:30:00Z'),
            endsAt: utc('2026-12-10T05:30:00Z'),
            localDate: '2026-12-10',
        });
    });

    it('rejects a start off the slot grid or outside opening hours', () => {
        // 10:10 local is not a slot boundary; 05:30 local is before opening.
        const misaligned = errorOf(() => resolveSlotRange(BHIWANDI, utc('2026-12-10T04:40Z'), 1));
        const early = errorOf(() => resolveSlotRange(BHIWANDI, utc('2026-12-10T00:00Z'), 1));

        expect(misaligned.code).toBe('OUTSIDE_OPERATING_HOURS');
        expect(misaligned.statusCode).toBe(422);
        expect(early.code).toBe('OUTSIDE_OPERATING_HOURS');
    });

    it('rejects a booking that would run past closing time', () => {
        // 21:30 local is the last slot: one slot ends at 22:00, two would end at 22:30.
        const lastSlot = utc('2026-12-10T16:00:00Z');
        const overrun = errorOf(() => resolveSlotRange(BHIWANDI, lastSlot, 2));

        expect(resolveSlotRange(BHIWANDI, lastSlot, 1).endsAt).toEqual(utc('2026-12-10T16:30Z'));
        expect(overrun.code).toBe('OUTSIDE_OPERATING_HOURS');
    });

    it('answers 400 on the slotCount field above the facility maximum', () => {
        const error = errorOf(() => resolveSlotRange(BHIWANDI, utc('2026-12-10T04:30Z'), 5));

        expect(error.statusCode).toBe(400);
        expect(error.code).toBe('VALIDATION_FAILED');
        expect(error.details).toMatchObject({ issues: [{ location: 'body', path: 'slotCount' }] });
    });

    it('refuses a booking that spans the repeated fall-back hour', () => {
        // 01:30 EDT is 05:30 UTC; the next grid slot is 02:00 EST (07:00 UTC), not 06:00 UTC.
        const error = errorOf(() => resolveSlotRange(NEW_YORK_NIGHT, utc('2027-11-07T05:30Z'), 2));

        expect(error.code).toBe('OUTSIDE_OPERATING_HOURS');
    });
});

describe('time guards', () => {
    it('requires 30 minutes of notice on the given clock', () => {
        const now = utc('2026-12-10T04:00:00Z');
        const tooSoon = errorOf(() => assertBookingNotice(utc('2026-12-10T04:29:59Z'), now));

        expect(() => assertBookingNotice(utc('2026-12-10T04:30:00Z'), now)).not.toThrow();
        expect(tooSoon.code).toBe('BOOKING_NOTICE_TOO_SHORT');
    });

    it('limits dates to today through horizon - 1 and reports the bounds', () => {
        const pastHorizon = errorOf(() => assertWithinHorizon('2026-12-17', '2026-12-10', 7));
        const yesterday = errorOf(() => assertWithinHorizon('2026-12-09', '2026-12-10', 30));

        expect(() => assertWithinHorizon('2026-12-16', '2026-12-10', 7)).not.toThrow();
        expect(pastHorizon.code).toBe('OUTSIDE_BOOKING_HORIZON');
        expect(pastHorizon.details).toEqual({
            today: '2026-12-10',
            lastBookableDate: '2026-12-16',
        });
        expect(yesterday.statusCode).toBe(422);
    });

    it('opens the late-cancel window exactly windowMinutes before the start', () => {
        const startsAt = utc('2026-12-10T10:00:00Z');

        expect(isInsideLateCancelWindow(startsAt, utc('2026-12-10T05:59:59Z'), 240)).toBe(false);
        expect(isInsideLateCancelWindow(startsAt, utc('2026-12-10T06:00:00Z'), 240)).toBe(true);
        expect(isInsideLateCancelWindow(startsAt, utc('2026-12-10T10:10:00Z'), 240)).toBe(true);
        expect(isPastGracePeriod(startsAt, utc('2026-12-10T10:14:59Z'), 15)).toBe(false);
        expect(isPastGracePeriod(startsAt, utc('2026-12-10T10:15:00Z'), 15)).toBe(true);
    });

    it('finds the slot the facility clock is in, and none while closed', () => {
        // 10:47 local is inside the 10:30 slot; 05:59 and 22:00 local are closed.
        const inSlot = currentSlotStart(BHIWANDI, utc('2026-12-10T05:17:00Z'));

        expect(inSlot).toEqual(utc('2026-12-10T05:00:00Z'));
        expect(currentSlotStart(BHIWANDI, utc('2026-12-10T00:29:00Z'))).toBeNull();
        expect(currentSlotStart(BHIWANDI, utc('2026-12-10T16:30:00Z'))).toBeNull();
    });
});

describe('appointment state machine', () => {
    it('allows only the forward lifecycle and treats final statuses as final', () => {
        expect(canTransition('CONFIRMED', 'CHECKED_IN')).toBe(true);
        expect(canTransition('CHECKED_IN', 'AT_DOOR')).toBe(true);
        expect(canTransition('AT_DOOR', 'CANCELLED')).toBe(false);
        expect(canTransition('COMPLETED', 'CANCELLED')).toBe(false);
        expect(canTransition('CANCELLED', 'CONFIRMED')).toBe(false);
    });

    it('lets operators cancel a checked-in truck, not carriers; reschedules only CONFIRMED', () => {
        const carrierLate = errorOf(() => assertCanCancel('CHECKED_IN', 'CARRIER_DISPATCHER'));
        const twice = errorOf(() => assertCanCancel('CANCELLED', 'OPERATOR_ADMIN'));

        expect(() => assertCanCancel('CONFIRMED', 'CARRIER_DISPATCHER')).not.toThrow();
        expect(() => assertCanCancel('CHECKED_IN', 'OPERATOR_ADMIN')).not.toThrow();
        expect(carrierLate.details).toEqual({ status: 'CHECKED_IN', reason: undefined });
        expect(twice.statusCode).toBe(409);
        expect(errorOf(() => assertCanReschedule('CHECKED_IN')).code).toBe('INVALID_STATE');
        expect(() => assertCanReschedule('CONFIRMED')).not.toThrow();
    });
});
