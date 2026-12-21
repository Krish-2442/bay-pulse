import type { components } from '../../lib/apiSchema';

type LedgerAccount = components['schemas']['LedgerEntry']['account'];
type PaymentMethod = NonNullable<components['schemas']['Payment']['method']>;

export interface StatementMonth {
    // YYYY-MM, the format GET /statements expects
    value: string;
    label: string;
}

// Statements, receipts and payment times all follow India time, like the statement job
export const MONEY_TIME_ZONE = 'Asia/Kolkata';

export const STATEMENT_MONTH_COUNT = 12;

export const LEDGER_ACCOUNT_LABELS: Record<LedgerAccount, string> = {
    CARRIER_RECEIVABLE: 'Carrier receivable',
    LUMPER_REVENUE: 'Lumper fee',
    DETENTION_EXPENSE: 'Detention credit',
    NO_SHOW_REVENUE: 'No-show fee',
    LATE_CANCEL_REVENUE: 'Late-cancel fee',
    GATEWAY_CLEARING: 'Gateway clearing',
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
    UPI: 'UPI',
    CARD: 'Card',
    OTHER: 'Other',
};

const IST_DATE_TIME = new Intl.DateTimeFormat('en-IN', {
    timeZone: MONEY_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});

const IST_YEAR_MONTH = new Intl.DateTimeFormat('en-CA', {
    timeZone: MONEY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
});

// Month labels are built from a UTC date at midnight on the 1st, so UTC keeps the same month
const MONTH_LABEL = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
});

export function formatIstDateTime(iso: string): string {
    return IST_DATE_TIME.format(new Date(iso));
}

function istYearAndMonth(nowMs: number): { year: number; month: number } {
    const parts = IST_YEAR_MONTH.formatToParts(new Date(nowMs));
    const year = Number(parts.find((part) => part.type === 'year')?.value);
    const month = Number(parts.find((part) => part.type === 'month')?.value);

    return { year, month };
}

/** The current India-time month and the 11 before it, newest first. */
export function recentStatementMonths(nowMs: number): StatementMonth[] {
    const months: StatementMonth[] = [];
    let { year, month } = istYearAndMonth(nowMs);

    for (let index = 0; index < STATEMENT_MONTH_COUNT; index += 1) {
        months.push({
            value: `${year}-${String(month).padStart(2, '0')}`,
            label: MONTH_LABEL.format(new Date(Date.UTC(year, month - 1, 1))),
        });

        month -= 1;

        if (month === 0) {
            month = 12;
            year -= 1;
        }
    }

    return months;
}
