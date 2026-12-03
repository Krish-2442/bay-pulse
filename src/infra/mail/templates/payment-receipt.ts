import { formatFacilityDateTime, formatInr } from './format.js';
import { renderContent, type RenderedEmail } from './layout.js';

export type PaymentMethod = 'UPI' | 'CARD' | 'OTHER';

export interface PaymentReceiptData {
    payeeName: string;
    amountPaise: number;
    method: PaymentMethod;
    gatewayPaymentId: string;
    capturedAt: string;
    timeZone: string;
    paymentUrl: string;
}

export interface PaymentReceiptMessage {
    template: 'payment-receipt';
    to: string;
    data: PaymentReceiptData;
}

const methodLabel = (method: PaymentMethod): string => {
    switch (method) {
        case 'UPI':
            return 'UPI';
        case 'CARD':
            return 'Card';
        case 'OTHER':
            return 'Other';
    }
};

export const renderPaymentReceipt = (data: PaymentReceiptData): RenderedEmail => {
    const amount = formatInr(data.amountPaise);

    return renderContent({
        subject: `Payment received: ${amount} to ${data.payeeName}`,
        preheader: `Payment ${data.gatewayPaymentId} was captured.`,
        heading: `We received your payment of ${amount}`,
        paragraphs: [
            `Your payment to ${data.payeeName} was captured and applied to your balance. ` +
                'The PDF receipt lists every charge it settles.',
        ],
        details: [
            { label: 'Paid to', value: data.payeeName },
            { label: 'Amount', value: amount },
            { label: 'Method', value: methodLabel(data.method) },
            { label: 'Payment ID', value: data.gatewayPaymentId },
            { label: 'Paid at', value: formatFacilityDateTime(data.capturedAt, data.timeZone) },
        ],
        action: { label: 'View payment and receipt', url: data.paymentUrl },
        footnote:
            'Keep this email for your records. No card or UPI details are stored by BayPulse.',
    });
};
