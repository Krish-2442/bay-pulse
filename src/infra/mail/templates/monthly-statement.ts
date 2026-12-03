import { formatInr, formatMonth } from './format.js';
import { renderContent, type RenderedEmail } from './layout.js';

export type StatementRecipient = 'OPERATOR' | 'CARRIER';

export interface MonthlyStatementData {
    recipient: StatementRecipient;
    counterpartyName: string;
    month: string;
    closingBalancePaise: number;
    statementsUrl: string;
}

export interface MonthlyStatementMessage {
    template: 'monthly-statement';
    to: string;
    data: MonthlyStatementData;
}

// Stored balances are carrier-receivable: positive means the carrier owes the operator.
const describeBalance = (data: MonthlyStatementData): string => {
    const amount = formatInr(Math.abs(data.closingBalancePaise));

    if (data.closingBalancePaise === 0) {
        return 'Settled, nothing outstanding';
    }

    const carrierOwes = data.closingBalancePaise > 0;

    if (data.recipient === 'CARRIER') {
        return carrierOwes ? `You owe ${amount}` : `${amount} in credit to you`;
    }

    return carrierOwes ? `${amount} owed to you` : `${amount} in credit to the carrier`;
};

export const renderMonthlyStatement = (data: MonthlyStatementData): RenderedEmail => {
    const month = formatMonth(data.month);
    const balance = describeBalance(data);

    return renderContent({
        subject: `Your ${month} statement with ${data.counterpartyName}`,
        preheader: `Closing balance: ${balance}.`,
        heading: `${month} statement with ${data.counterpartyName}`,
        paragraphs: [
            `Your statement for ${month} is ready. It lists every charge, credit and payment ` +
                `between you and ${data.counterpartyName} during the month.`,
        ],
        details: [
            { label: 'Month', value: month },
            { label: 'Counterparty', value: data.counterpartyName },
            { label: 'Closing balance', value: balance },
        ],
        action: { label: 'Download statement', url: data.statementsUrl },
    });
};
