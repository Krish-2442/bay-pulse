import { describe, expect, it } from 'vitest';

import {
    assertJobId,
    deadLetterJobId,
    detentionJobId,
    emailJobId,
    noShowJobId,
    reminderJobId,
} from '../../src/infra/queue/job-ids.js';

const APPOINTMENT_ID = '019b0a6e-4c2d-7f10-8a3b-5d6e7f809a1b';
const STARTS_AT = new Date('2026-12-15T04:30:00.000Z');

describe('job ids', () => {
    it('builds the same id for the same appointment and start, a new one after a reschedule', () => {
        const first = noShowJobId(APPOINTMENT_ID, STARTS_AT);
        const again = noShowJobId(APPOINTMENT_ID, new Date(STARTS_AT.getTime()));
        const moved = noShowJobId(APPOINTMENT_ID, new Date('2026-12-15T05:00:00.000Z'));

        expect(first).toBe(`noshow-${APPOINTMENT_ID}-${STARTS_AT.getTime()}`);
        expect(again).toBe(first);
        expect(moved).not.toBe(first);
        expect(reminderJobId(APPOINTMENT_ID, STARTS_AT)).toBe(
            `remind-${APPOINTMENT_ID}-${STARTS_AT.getTime()}`,
        );
        expect(detentionJobId(APPOINTMENT_ID)).toBe(`detention-${APPOINTMENT_ID}`);
    });

    it('never produces a colon or an all-digit id', () => {
        const ids = [
            reminderJobId(APPOINTMENT_ID, STARTS_AT),
            noShowJobId(APPOINTMENT_ID, STARTS_AT),
            detentionJobId(APPOINTMENT_ID),
            emailJobId('remind-abc-123', APPOINTMENT_ID),
            deadLetterJobId('emails', '42'),
        ];

        for (const id of ids) {
            expect(id).not.toContain(':');
            expect(id).not.toMatch(/^\d+$/);
        }
    });

    it('rejects ids BullMQ would refuse', () => {
        expect(() => assertJobId('noshow:abc')).toThrow(/Invalid job id/);
        expect(() => assertJobId('12345')).toThrow(/Invalid job id/);
        expect(() => assertJobId('')).toThrow(/Invalid job id/);
        expect(assertJobId('noshow-abc')).toBe('noshow-abc');
    });

    it('turns a scheduler job id into a valid dead-letter id', () => {
        const id = deadLetterJobId('maintenance', 'repeat:no-show-sweeper:1765400000000');

        expect(id).toBe('dlq-maintenance-repeat-no-show-sweeper-1765400000000');
    });
});
