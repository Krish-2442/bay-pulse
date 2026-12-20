import { describe, expect, it } from 'vitest';

import { statementJobId, webhookJobId } from '../../src/infra/queue/job-ids.js';
import { statementObjectKey } from '../../src/modules/documents/document-keys.js';
import { monthBounds, previousMonth } from '../../src/modules/documents/statement-source.js';

const OPERATOR = '0195f000-0000-7000-8000-000000000001';
const CARRIER = '0195f000-0000-7000-8000-000000000002';

describe('statement months in India time', () => {
    it('starts and ends each month at IST midnight', () => {
        expect(monthBounds('2026-11')).toEqual({
            startsAt: new Date('2026-10-31T18:30:00.000Z'),
            endsAt: new Date('2026-11-30T18:30:00.000Z'),
        });
        expect(monthBounds('2026-12').endsAt).toEqual(new Date('2026-12-31T18:30:00.000Z'));
    });

    it('picks the month that just closed in India, not in UTC', () => {
        // 02:00 IST on 1 December is still 30 November in UTC.
        expect(previousMonth(new Date('2026-11-30T20:30:00.000Z'))).toBe('2026-11');
        expect(previousMonth(new Date('2026-11-30T18:00:00.000Z'))).toBe('2026-10');
        expect(previousMonth(new Date('2027-01-01T00:00:00.000Z'))).toBe('2026-12');
    });
});

describe('statement keys and job ids', () => {
    it('keeps one key per copy and rejects bad months', () => {
        expect(statementObjectKey(OPERATOR, CARRIER, '2026-11', 'OPERATOR')).toBe(
            `statements/${OPERATOR}/${CARRIER}/2026-11-operator.pdf`,
        );
        expect(statementObjectKey(OPERATOR, CARRIER, '2026-11', 'CARRIER')).toBe(
            `statements/${OPERATOR}/${CARRIER}/2026-11-carrier.pdf`,
        );
        expect(() => statementObjectKey(OPERATOR, CARRIER, '2026-13', 'OPERATOR')).toThrow();
        expect(() => statementObjectKey('../x', CARRIER, '2026-11', 'OPERATOR')).toThrow();
    });

    it('builds BullMQ-safe ids without colons', () => {
        expect(statementJobId(OPERATOR, CARRIER, '2026-11')).toBe(
            `statement-${OPERATOR}-${CARRIER}-202611`,
        );
        expect(webhookJobId(OPERATOR)).toBe(`whk-${OPERATOR}`);
    });
});
