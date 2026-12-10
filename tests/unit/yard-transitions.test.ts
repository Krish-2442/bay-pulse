import { describe, expect, it } from 'vitest';

import { AppointmentStatus } from '../../src/generated/prisma/enums.js';
import { assertCheckInOnTime } from '../../src/modules/appointments/booking-rules.js';
import { assertOpen, assertTransition } from '../../src/modules/appointments/state-machine.js';

const thrownBy = (action: () => void): unknown => {
    try {
        action();
    } catch (error) {
        return error;
    }

    throw new Error('Expected the call to throw');
};

const { CONFIRMED, CHECKED_IN, AT_DOOR, COMPLETED, CANCELLED, NO_SHOW } = AppointmentStatus;

describe('assertTransition', () => {
    it.each<[AppointmentStatus, AppointmentStatus]>([
        [CONFIRMED, CHECKED_IN],
        [CHECKED_IN, AT_DOOR],
        [AT_DOOR, COMPLETED],
        [CONFIRMED, NO_SHOW],
    ])('allows %s to %s', (from, to) => {
        expect(() => assertTransition(from, to)).not.toThrow();
    });

    it.each<[AppointmentStatus, AppointmentStatus]>([
        [CONFIRMED, AT_DOOR],
        [CHECKED_IN, COMPLETED],
        [CHECKED_IN, CHECKED_IN],
        [NO_SHOW, CHECKED_IN],
        [COMPLETED, AT_DOOR],
        [CHECKED_IN, NO_SHOW],
    ])('rejects %s to %s with 409 INVALID_STATE naming the current status', (from, to) => {
        expect(thrownBy(() => assertTransition(from, to))).toMatchObject({
            code: 'INVALID_STATE',
            statusCode: 409,
            details: { status: from },
        });
    });
});

describe('assertOpen', () => {
    it.each([CONFIRMED, CHECKED_IN, AT_DOOR])('lets %s change doors and pallets', (status) => {
        expect(() => assertOpen(status)).not.toThrow();
    });

    it.each([COMPLETED, CANCELLED, NO_SHOW])('freezes a %s appointment', (status) => {
        expect(thrownBy(() => assertOpen(status))).toMatchObject({ code: 'INVALID_STATE' });
    });
});

describe('assertCheckInOnTime', () => {
    const startsAt = new Date('2026-12-10T04:30:00.000Z');

    it('accepts an early arrival and the last instant of grace', () => {
        expect(() =>
            assertCheckInOnTime(startsAt, new Date('2026-12-10T03:00:00.000Z'), 15),
        ).not.toThrow();
        expect(() =>
            assertCheckInOnTime(startsAt, new Date('2026-12-10T04:45:00.000Z'), 15),
        ).not.toThrow();
    });

    it('answers 409 GRACE_PERIOD_ENDED one millisecond after grace', () => {
        const late = new Date('2026-12-10T04:45:00.001Z');

        expect(thrownBy(() => assertCheckInOnTime(startsAt, late, 15))).toMatchObject({
            code: 'GRACE_PERIOD_ENDED',
            statusCode: 409,
            details: { graceEndedAt: '2026-12-10T04:45:00.000Z' },
        });
    });
});
