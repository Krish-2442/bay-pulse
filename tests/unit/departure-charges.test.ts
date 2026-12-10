import { describe, expect, it } from 'vitest';

import { EntryDirection, LedgerAccount } from '../../src/generated/prisma/enums.js';
import {
    computeDepartureCharges,
    detentionClockStart,
    type DepartureInput,
} from '../../src/modules/appointments/departure-charges.js';
import {
    departureJournal,
    noShowFeeJournal,
    reversalOf,
    type JournalLine,
} from '../../src/modules/ledger/journals.js';

const at = (clock: string): Date => new Date(`2026-12-10T${clock}.000Z`);

// Facility settings of the seeded Bhiwandi DC-1: 120 free minutes, ₹500 per 15-minute block,
// ₹25 per pallet.
const departure = (overrides: Partial<DepartureInput> = {}): DepartureInput => {
    return {
        startsAt: at('04:30:00'),
        checkedInAt: at('04:35:00'),
        departedAt: at('07:20:00'),
        freeMinutes: 120,
        detentionBlockPaise: 50_000,
        palletCount: 20,
        lumperPalletPaise: 2_500,
        ...overrides,
    };
};

const netPerAccount = (lines: JournalLine[]): Map<LedgerAccount, number> => {
    const totals = new Map<LedgerAccount, number>();

    for (const line of lines) {
        const signed =
            line.direction === EntryDirection.DEBIT ? line.amountPaise : -line.amountPaise;
        totals.set(line.account, (totals.get(line.account) ?? 0) + signed);
    }

    return totals;
};

const sideTotal = (lines: JournalLine[], direction: EntryDirection): number => {
    let total = 0;

    for (const line of lines) {
        if (line.direction === direction) {
            total += line.amountPaise;
        }
    }

    return total;
};

describe('computeDepartureCharges', () => {
    it('starts the clock at check-in for a late truck and bills completed blocks only', () => {
        const charges = computeDepartureCharges(departure());

        expect(charges.clockStartedAt).toEqual(at('04:35:00'));
        expect(charges).toMatchObject({
            dwellMinutes: 165,
            detentionBlocks: 3,
            detentionPaise: 150_000,
            lumperPaise: 50_000,
        });
    });

    it('starts the clock at the slot for an early truck, so waiting for its own slot is free', () => {
        expect(detentionClockStart(at('04:00:00'), at('04:30:00'))).toEqual(at('04:30:00'));

        // 134 whole minutes after the slot start: 14 minutes over free time is not a block yet.
        const charges = computeDepartureCharges(
            departure({ checkedInAt: at('04:00:00'), departedAt: at('06:44:59') }),
        );

        expect(charges).toMatchObject({ dwellMinutes: 134, detentionBlocks: 0, detentionPaise: 0 });
    });

    it('bills the first block at exactly 15 minutes over free time', () => {
        const charges = computeDepartureCharges(departure({ departedAt: at('06:50:00') }));

        expect(charges).toMatchObject({
            dwellMinutes: 135,
            detentionBlocks: 1,
            detentionPaise: 50_000,
        });
    });

    it('never produces negative dwell when the truck leaves before its slot starts', () => {
        const charges = computeDepartureCharges(
            departure({ checkedInAt: at('03:50:00'), departedAt: at('04:10:00') }),
        );

        expect(charges).toMatchObject({ dwellMinutes: 0, detentionBlocks: 0, lumperPaise: 50_000 });
    });

    it('returns whole paise for every amount', () => {
        const charges = computeDepartureCharges(departure({ palletCount: 37 }));

        expect(Number.isInteger(charges.lumperPaise)).toBe(true);
        expect(Number.isInteger(charges.detentionPaise)).toBe(true);
    });
});

describe('journal builders', () => {
    it('nets lumper against detention on the carrier receivable in one balanced journal', () => {
        const lines = departureJournal(50_000, 150_000);

        expect(sideTotal(lines, EntryDirection.DEBIT)).toBe(
            sideTotal(lines, EntryDirection.CREDIT),
        );
        expect(netPerAccount(lines).get(LedgerAccount.CARRIER_RECEIVABLE)).toBe(-100_000);
        expect(netPerAccount(lines).get(LedgerAccount.LUMPER_REVENUE)).toBe(-50_000);
        expect(netPerAccount(lines).get(LedgerAccount.DETENTION_EXPENSE)).toBe(150_000);
    });

    it('leaves zero-amount detention lines for postJournal to skip', () => {
        const lines = departureJournal(50_000, 0);

        expect(lines.filter((line) => line.amountPaise > 0)).toHaveLength(2);
    });

    it('reverses a fee exactly, so fee plus waiver nets every account to zero', () => {
        const fee = noShowFeeJournal(150_000);
        const waiver = reversalOf(fee);

        expect(waiver).toEqual([
            {
                account: LedgerAccount.CARRIER_RECEIVABLE,
                direction: EntryDirection.CREDIT,
                amountPaise: 150_000,
            },
            {
                account: LedgerAccount.NO_SHOW_REVENUE,
                direction: EntryDirection.DEBIT,
                amountPaise: 150_000,
            },
        ]);

        for (const total of netPerAccount([...fee, ...waiver]).values()) {
            expect(total).toBe(0);
        }
    });
});
