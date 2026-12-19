import { EntryDirection, LedgerAccount } from '../../generated/prisma/enums.js';
import type { Tx } from '../../infra/db/tx.js';
import { newId } from '../../shared/ids.js';

export interface JournalLine {
    account: LedgerAccount;
    direction: EntryDirection;
    amountPaise: number;
}

const transfer = (
    debit: LedgerAccount,
    credit: LedgerAccount,
    amountPaise: number,
): JournalLine[] => {
    return [
        { account: debit, direction: EntryDirection.DEBIT, amountPaise },
        { account: credit, direction: EntryDirection.CREDIT, amountPaise },
    ];
};

/**
 * Writes one journal under its appointment event, skipping zero-amount lines. The deferred
 * ledger_journal_must_balance trigger checks at COMMIT that debits equal credits.
 */
export const postJournal = async (tx: Tx, eventId: string, lines: JournalLine[]): Promise<void> => {
    const postable = lines.filter((line) => line.amountPaise > 0);

    if (postable.length === 0) {
        return;
    }

    // newId() is monotonic within the process, so the ledger lists lines in the order written.
    await tx.ledgerEntry.createMany({
        data: postable.map((line) => ({ id: newId(), eventId, ...line })),
    });
};

/** A carrier cancelled inside the window: the carrier owes the fee and the operator earns it. */
export const lateCancelFeeJournal = (feePaise: number): JournalLine[] => {
    return transfer(LedgerAccount.CARRIER_RECEIVABLE, LedgerAccount.LATE_CANCEL_REVENUE, feePaise);
};

/** The truck never arrived within the grace period. */
export const noShowFeeJournal = (feePaise: number): JournalLine[] => {
    return transfer(LedgerAccount.CARRIER_RECEIVABLE, LedgerAccount.NO_SHOW_REVENUE, feePaise);
};

/**
 * One departure journal nets both charges against the carrier's receivable: unloading raises
 * what the carrier owes, detention (the operator kept the truck waiting) lowers it.
 */
export const departureJournal = (lumperPaise: number, detentionPaise: number): JournalLine[] => {
    return [
        ...transfer(LedgerAccount.CARRIER_RECEIVABLE, LedgerAccount.LUMPER_REVENUE, lumperPaise),
        ...transfer(
            LedgerAccount.DETENTION_EXPENSE,
            LedgerAccount.CARRIER_RECEIVABLE,
            detentionPaise,
        ),
    ];
};

/**
 * A captured settlement: the gateway now holds the money (clearing account) and the carrier owes
 * that much less. A payment larger than the balance leaves the carrier in credit.
 */
export const paymentCapturedJournal = (amountPaise: number): JournalLine[] => {
    return transfer(LedgerAccount.GATEWAY_CLEARING, LedgerAccount.CARRIER_RECEIVABLE, amountPaise);
};

/** The exact mirror of a posted journal: corrections add lines, they never edit old ones. */
export const reversalOf = (lines: JournalLine[]): JournalLine[] => {
    return lines.map((line) => ({
        account: line.account,
        direction:
            line.direction === EntryDirection.DEBIT ? EntryDirection.CREDIT : EntryDirection.DEBIT,
        amountPaise: line.amountPaise,
    }));
};
