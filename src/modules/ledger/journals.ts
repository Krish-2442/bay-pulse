import { EntryDirection, LedgerAccount } from '../../generated/prisma/enums.js';
import type { Tx } from '../../infra/db/tx.js';

export interface JournalLine {
    account: LedgerAccount;
    direction: EntryDirection;
    amountPaise: number;
}

/**
 * Writes one journal under its appointment event, skipping zero-amount lines. The deferred
 * ledger_journal_must_balance trigger checks at COMMIT that debits equal credits.
 */
export const postJournal = async (tx: Tx, eventId: string, lines: JournalLine[]): Promise<void> => {
    const postable = lines.filter((line) => line.amountPaise > 0);

    if (postable.length === 0) {
        return;
    }

    await tx.ledgerEntry.createMany({
        data: postable.map((line) => ({ eventId, ...line })),
    });
};

/** A carrier cancelled inside the window: the carrier owes the fee and the operator earns it. */
export const lateCancelFeeJournal = (feePaise: number): JournalLine[] => {
    return [
        {
            account: LedgerAccount.CARRIER_RECEIVABLE,
            direction: EntryDirection.DEBIT,
            amountPaise: feePaise,
        },
        {
            account: LedgerAccount.LATE_CANCEL_REVENUE,
            direction: EntryDirection.CREDIT,
            amountPaise: feePaise,
        },
    ];
};
