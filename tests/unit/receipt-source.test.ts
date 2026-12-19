import { describe, expect, it } from 'vitest';

import {
    paymentExpiryJobId,
    paymentReceiptEmailSource,
    receiptJobId,
} from '../../src/infra/queue/job-ids.js';
import { receiptFilename, receiptObjectKey } from '../../src/modules/documents/document-keys.js';
import {
    buildReceiptInput,
    receiptItemsSince,
    type ReceiptSource,
    type ReceivableLine,
} from '../../src/modules/documents/receipt-source.js';
import { renderReceipt } from '../../src/modules/documents/receipt.pdf.js';

const PAYMENT_ID = '019b2f6e-4c2d-7f10-8a3b-5d6e7f809a1b';
const CAPTURED_AT = new Date('2026-12-18T06:30:00.000Z');

const line = (
    eventType: ReceivableLine['eventType'],
    direction: ReceivableLine['direction'],
    amountPaise: number,
    loadReference = 'PO-1001',
): ReceivableLine => ({ eventType, direction, amountPaise, loadReference });

const SOURCE: ReceiptSource = {
    paymentId: PAYMENT_ID,
    amountPaise: 72_500,
    status: 'CAPTURED',
    method: 'UPI',
    gatewayPaymentId: 'pay_sim_0a1b2c3d4e5f60',
    capturedAt: CAPTURED_AT,
    captureEventId: '019b2f6e-5000-7000-8000-000000000001',
    captureEventAt: CAPTURED_AT,
    appointmentId: '019b2f6e-4000-7000-8000-000000000002',
    operatorOrgId: '019b2f6e-4000-7000-8000-000000000003',
    operatorName: 'Bhiwandi Logistics Parks',
    carrierOrgId: '019b2f6e-4000-7000-8000-000000000004',
    carrierName: 'Konkan Roadways',
    facilityName: 'Bhiwandi DC-1',
    timezone: 'Asia/Kolkata',
    freeMinutes: 120,
    loadReference: 'PO-1003',
    doorCode: 'D02',
    doorType: 'DRY',
    startsAt: new Date('2026-12-17T04:30:00.000Z'),
    endsAt: new Date('2026-12-17T05:00:00.000Z'),
    dwellMinutes: 95,
};

describe('receipt items', () => {
    it('lists only the lines after the last settled point', () => {
        const lines = [
            line('COMPLETED', 'DEBIT', 30_000, 'PO-1001'),
            line('PAYMENT_CAPTURED', 'CREDIT', 30_000, 'PO-1001'),
            line('NO_SHOW', 'DEBIT', 150_000, 'PO-1002'),
            line('FEE_WAIVED', 'CREDIT', 150_000, 'PO-1002'),
            line('COMPLETED', 'DEBIT', 75_000, 'PO-1003'),
            line('COMPLETED', 'CREDIT', 50_000, 'PO-1003'),
            line('CANCELLED', 'DEBIT', 47_500, 'PO-1004'),
        ];

        const items = receiptItemsSince(lines);

        // The waiver brought the balance back to zero, so only the last three lines are open.
        expect(items).toEqual([
            { kind: 'LUMPER', description: 'Load PO-1003', amountPaise: 75_000 },
            { kind: 'DETENTION', description: 'Load PO-1003', amountPaise: -50_000 },
            { kind: 'LATE_CANCEL_FEE', description: 'Load PO-1004', amountPaise: 47_500 },
        ]);
        expect(items.reduce((sum, item) => sum + item.amountPaise, 0)).toBe(72_500);
    });

    it('keeps every line when the balance never returned to zero', () => {
        const lines = [line('NO_SHOW', 'DEBIT', 150_000), line('COMPLETED', 'DEBIT', 2_500)];

        expect(receiptItemsSince(lines)).toHaveLength(2);
    });
});

describe('receipt document', () => {
    it('renders a receipt issued at the capture time', async () => {
        const lines = [line('CANCELLED', 'DEBIT', 72_500, 'PO-1003')];
        const input = buildReceiptInput(SOURCE, lines);

        expect(input.issuedAt).toBe(CAPTURED_AT.toISOString());
        expect(input.settlement).toEqual({
            method: 'UPI',
            gatewayPaymentId: 'pay_sim_0a1b2c3d4e5f60',
            capturedAt: CAPTURED_AT.toISOString(),
            amountPaise: 72_500,
        });

        const first = await renderReceipt(input);
        const again = await renderReceipt(buildReceiptInput(SOURCE, lines));

        expect(first.subarray(0, 5).toString('latin1')).toBe('%PDF-');
        // Re-rendering a lost receipt must give the same bytes as the original.
        expect(Buffer.compare(first, again)).toBe(0);
    });

    it('refuses to build a receipt for a payment that is not captured', () => {
        const pending: ReceiptSource = { ...SOURCE, status: 'CREATED', capturedAt: null };

        expect(() => buildReceiptInput(pending, [])).toThrow(/not captured/);
    });
});

describe('payment keys and job ids', () => {
    it('derives every key from the payment id', () => {
        expect(receiptObjectKey(PAYMENT_ID)).toBe(`receipts/${PAYMENT_ID}.pdf`);
        expect(receiptFilename(PAYMENT_ID)).toBe(`receipt-${PAYMENT_ID}.pdf`);
        expect(paymentExpiryJobId(PAYMENT_ID)).toBe(`payexp-${PAYMENT_ID}`);
        expect(receiptJobId(PAYMENT_ID)).toBe(`receipt-${PAYMENT_ID}`);
        expect(paymentReceiptEmailSource(PAYMENT_ID)).toBe(`receipt-${PAYMENT_ID}`);
    });

    it('refuses anything that is not a UUID as a storage key', () => {
        expect(() => receiptObjectKey('../gate-passes/x')).toThrow(/must be a UUID/);
    });
});
