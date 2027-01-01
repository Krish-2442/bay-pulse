import { describe, expect, it } from 'vitest';

import type {
    Availability,
    CreateFacilityBody,
    UpdateFacilityBody,
} from '../../src/modules/facilities/facilities.validation.js';

type Slot = Availability['slots'][number];
type FormValues = Record<keyof CreateFacilityBody, string>;

interface BookingRules {
    readLocalDate(value: string | null): string | null;
    canStartRange(
        slots: Slot[],
        index: number,
        count: number,
        minutes: number,
        now: number,
    ): boolean;
}

interface FacilityFormState {
    NEW_FACILITY_VALUES: FormValues;
    buildFacilityBody(values: FormValues): { body: CreateFacilityBody | null };
    changedFacilityFields(
        original: CreateFacilityBody,
        edited: CreateFacilityBody,
    ): UpdateFacilityBody;
}

// Vitest loads the actual web modules while each package keeps its own compiler settings.
const features = '../../web/src/features';
const currencyInput = '../../web/src/components/CurrencyInput.tsx';
const { safeNextPath } = (await import(`${features}/auth/navigation.ts`)) as {
    safeNextPath(raw: string | null): string;
};
const { readLocalDate, canStartRange } = (await import(
    `${features}/carrier-portal/bookingRules.ts`
)) as BookingRules;
const { rupeeTextToPaise } = (await import(currencyInput)) as {
    rupeeTextToPaise(text: string): number | null;
};
const { recentStatementMonths } = (await import(`${features}/money/moneyFormat.ts`)) as {
    recentStatementMonths(now: number): { value: string; label: string }[];
};
const { NEW_FACILITY_VALUES, buildFacilityBody, changedFacilityFields } = (await import(
    `${features}/settings/facilityFormState.ts`
)) as FacilityFormState;

describe('safeNextPath', () => {
    it('rejects external origins, ambiguous separators and normalized network paths', () => {
        for (const path of [
            null,
            '',
            'relative',
            'https://evil.com',
            '//evil.com',
            '/.//evil.com',
            '/a/..//evil.com',
            '/\\evil.com',
            '/x\\y',
        ]) {
            expect(safeNextPath(path), String(path)).toBe('/');
        }
    });

    it('blocks encoded controls and backslashes before and after query decoding', () => {
        for (const path of [
            '/%09/evil.com',
            '/%0a/evil.com',
            '/%5cevil.com',
            '/%5C/evil.com',
            '/%00/x',
            '/%1F/x',
            '/%7f/x',
        ]) {
            expect(safeNextPath(path), path).toBe('/');
            expect(safeNextPath(decodeURIComponent(path)), path).toBe('/');
        }
    });

    it('keeps internal routes and their query strings', () => {
        expect(safeNextPath('/yard-board')).toBe('/yard-board');
        const path = '/carrier/book?code=BHW1-7KQ2&date=2026-12-31';
        expect(safeNextPath(path)).toBe(path);
        expect(safeNextPath('/invitations/accept?token=abc')).toBe('/invitations/accept?token=abc');
    });
});

describe('readLocalDate', () => {
    it('rejects malformed dates and impossible months and days', () => {
        for (const date of [
            null,
            '',
            '2026-2-01',
            '2026-00-15',
            '2026-13-45',
            '2026-13-01',
            '2026-01-00',
            '2026-04-31',
            '2026-02-30',
        ]) {
            expect(readLocalDate(date), String(date)).toBeNull();
        }
    });

    it('handles leap years including the century exception', () => {
        expect(readLocalDate('2026-02-29')).toBeNull();
        expect(readLocalDate('1900-02-29')).toBeNull();
        expect(readLocalDate('2000-02-29')).toBe('2000-02-29');
        expect(readLocalDate('2028-02-29')).toBe('2028-02-29');
        expect(readLocalDate('2026-12-31')).toBe('2026-12-31');
    });
});

describe('canStartRange', () => {
    const now = Date.parse('2026-04-20T04:00:00Z');
    const first = { startsAt: '2026-04-20T04:30:00Z', localTime: '10:00', freeDoors: 1 };
    const second = { startsAt: '2026-04-20T05:00:00Z', localTime: '10:30', freeDoors: 1 };

    it('accepts a continuous range at exactly 30 minutes of notice', () => {
        expect(canStartRange([first, second], 0, 2, 30, now)).toBe(true);
        expect(canStartRange([first, second], 0, 2, 30, now + 1)).toBe(false);
    });

    it('rejects full, missing and nonconsecutive slots', () => {
        expect(canStartRange([first, { ...second, freeDoors: 0 }], 0, 2, 30, now)).toBe(false);
        expect(canStartRange([first, second], 1, 2, 30, now)).toBe(false);
        expect(canStartRange([first, second], 0, 2, 15, now)).toBe(false);
        expect(canStartRange([], 0, 1, 30, now)).toBe(false);
    });
});

describe('rupeeTextToPaise', () => {
    it('preserves integer paise and zero through decimal input', () => {
        expect(rupeeTextToPaise('0')).toBe(0);
        expect(rupeeTextToPaise(' 12 ')).toBe(1200);
        expect(rupeeTextToPaise('1500.5')).toBe(150050);
        expect(rupeeTextToPaise('1.01')).toBe(101);
        expect(rupeeTextToPaise('0.29')).toBe(29);
    });

    it('rejects negatives, excess precision and malformed amounts', () => {
        for (const text of ['', '-1', '1.234', '2e3', '1,000', '12345678', '12.3.4']) {
            expect(rupeeTextToPaise(text), text).toBeNull();
        }
    });
});

describe('recentStatementMonths', () => {
    it('moves to January at midnight in India and keeps twelve months newest first', () => {
        const midnight = Date.parse('2026-12-31T18:30:00Z');
        expect(recentStatementMonths(midnight - 1)[0]?.value).toBe('2026-12');
        const months = recentStatementMonths(midnight);
        expect(months).toHaveLength(12);
        expect(months[0]).toEqual({ value: '2027-01', label: 'January 2027' });
        expect(months[1]?.value).toBe('2026-12');
        expect(months[11]?.value).toBe('2026-02');
    });
});

describe('facility edits', () => {
    function settings(changes: Partial<FormValues> = {}): CreateFacilityBody {
        const values = { ...NEW_FACILITY_VALUES, name: 'Depot', ...changes };
        const { body } = buildFacilityBody(values);
        if (body === null) {
            throw new Error('Expected valid facility settings');
        }
        return body;
    }

    it('omits untouched fees and permits a single time edit', () => {
        expect(changedFacilityFields(settings(), settings({ graceMinutes: '25' }))).toEqual({
            graceMinutes: 25,
        });
        expect(changedFacilityFields(settings(), settings({ opensAt: '07:00' }))).toEqual({
            opensAt: '07:00',
        });
    });

    it('skips unchanged settings and equivalent formatting', () => {
        const original = settings();
        expect(changedFacilityFields(original, original)).toEqual({});
        expect(
            changedFacilityFields(
                original,
                settings({ name: ' Depot ', noShowFeePaise: '1500.0' }),
            ),
        ).toEqual({});
    });

    it('keeps explicit zeroes and converts changed fees to integer paise', () => {
        const edited = settings({
            freeMinutes: '0',
            lateCancelFeePaise: '0',
            noShowFeePaise: '1499.99',
        });
        expect(changedFacilityFields(settings(), edited)).toEqual({
            freeMinutes: 0,
            lateCancelFeePaise: 0,
            noShowFeePaise: 149999,
        });
    });
});
