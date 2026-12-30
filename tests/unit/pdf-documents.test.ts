import { describe, expect, it } from 'vitest';

import { gatePassQrPayload, renderGatePass } from '../../src/modules/documents/gate-pass.pdf.js';
import {
    DocumentInputError,
    formatInrFromPaise,
    sanitizePdfText,
} from '../../src/modules/documents/pdf-text.js';
import { renderReceipt } from '../../src/modules/documents/receipt.pdf.js';
import { reconcileStatement, renderStatement } from '../../src/modules/documents/statement.pdf.js';
import {
    APP_ORIGIN,
    APPOINTMENT_ID,
    GATE_PASS_SAMPLE,
    RECEIPT_SAMPLE,
    drawnText,
    statementSample,
} from '../helpers/pdf-fixtures.js';

// Page contents are Flate-compressed, but object dictionaries and the Info block stay readable
const asLatin1 = (pdf: Buffer): string => pdf.toString('latin1');

const pageCount = (pdf: Buffer): number => asLatin1(pdf).match(/\/Type \/Page\b/g)?.length ?? 0;

const expectCompletePdf = (pdf: Buffer): void => {
    expect(asLatin1(pdf.subarray(0, 5))).toBe('%PDF-');
    expect(asLatin1(pdf).trimEnd().endsWith('%%EOF')).toBe(true);
};

// Everything the built-in fonts can draw without corruption
const WIN_ANSI_SAFE = /^[\x20-\x7E\u00A0-\u00FF\u20AC]*$/;

describe('formatInrFromPaise', () => {
    it('formats zero, small and Indian-grouped amounts from integer paise', () => {
        expect(formatInrFromPaise(0)).toBe('INR 0.00');
        expect(formatInrFromPaise(5)).toBe('INR 0.05');
        expect(formatInrFromPaise(12_345_678)).toBe('INR 1,23,456.78');
        expect(formatInrFromPaise(123_456_789)).toBe('INR 12,34,567.89');
    });

    it('prints credits with a leading ASCII minus', () => {
        expect(formatInrFromPaise(-50_000)).toBe('-INR 500.00');
        expect(formatInrFromPaise(-1)).toBe('-INR 0.01');
    });

    it('rejects fractional and unsafe amounts', () => {
        expect(() => formatInrFromPaise(1.5)).toThrow(DocumentInputError);
        expect(() => formatInrFromPaise(Number.MAX_SAFE_INTEGER + 1)).toThrow(DocumentInputError);
    });
});

describe('sanitizePdfText', () => {
    it('replaces the rupee sign with INR', () => {
        expect(sanitizePdfText('₹500')).toBe('INR 500');
        expect(sanitizePdfText('Fee ₹ 1,250.00')).toBe('Fee INR 1,250.00');
    });

    it('folds curly quotes, dashes, minus and ellipsis to ASCII', () => {
        const messy = '“Deccan” — Bhiwandi’s dock – −5…';
        expect(sanitizePdfText(messy)).toBe('"Deccan" - Bhiwandi\'s dock - -5...');
    });

    it('turns special spaces into normal spaces and drops zero-width characters', () => {
        expect(sanitizePdfText('2:30 pm IST​')).toBe('2:30 pm IST');
    });

    it('keeps base letters of accented names and marks unsupported scripts with ?', () => {
        expect(sanitizePdfText('Śrī Logistics')).toBe('Sri Logistics');
        expect(sanitizePdfText('भिवंडी')).toMatch(/^\?+$/);
    });

    it('leaves Latin-1 text and the euro sign untouched and never emits unsafe characters', () => {
        expect(sanitizePdfText('Café €5')).toBe('Café €5');
        expect(sanitizePdfText('₹☃\u{1F69A} Truck 中')).toMatch(WIN_ANSI_SAFE);
    });
});

describe('gatePassQrPayload', () => {
    it('encodes only the appointment link on the app origin', () => {
        const expected = `${APP_ORIGIN}/appointments?appointment=${APPOINTMENT_ID}`;

        expect(gatePassQrPayload(APP_ORIGIN, APPOINTMENT_ID)).toBe(expected);
        expect(gatePassQrPayload(`${APP_ORIGIN}/`, APPOINTMENT_ID)).toBe(expected);
    });

    it('rejects origins that could carry secrets or other data onto paper', () => {
        const badOrigins = [
            'not a url',
            'ftp://files.example.com',
            'https://user:secret@app.example.com',
            'https://app.example.com/?token=abc',
            'https://app.example.com/portal',
            'https://app.example.com/#session=abc',
        ];

        for (const origin of badOrigins) {
            expect(() => gatePassQrPayload(origin, APPOINTMENT_ID)).toThrow(DocumentInputError);
        }
    });

    it('rejects appointment ids that are not UUIDs', () => {
        expect(() => gatePassQrPayload(APP_ORIGIN, 'abc')).toThrow(DocumentInputError);
        expect(() => gatePassQrPayload(APP_ORIGIN, `${APPOINTMENT_ID}&token=abc`)).toThrow(
            DocumentInputError,
        );
    });
});

describe('renderGatePass', () => {
    it('renders a complete one-page PDF with its title and the QR image', async () => {
        const pdf = await renderGatePass(GATE_PASS_SAMPLE);

        expectCompletePdf(pdf);
        expect(pageCount(pdf)).toBe(1);
        expect(asLatin1(pdf)).toContain('(Gate pass LR-4471)');
        expect(asLatin1(pdf)).toContain('/Subtype /Image');
    });

    it('produces identical bytes for identical input', async () => {
        const first = await renderGatePass(GATE_PASS_SAMPLE);
        const second = await renderGatePass(GATE_PASS_SAMPLE);

        expect(Buffer.compare(first, second)).toBe(0);
    });

    it('rejects a secret-bearing origin before rendering', async () => {
        const input = { ...GATE_PASS_SAMPLE, appOrigin: 'https://app.example.com/?token=abc' };

        await expect(renderGatePass(input)).rejects.toMatchObject({ reason: 'INVALID_APP_ORIGIN' });
    });
});

describe('renderReceipt', () => {
    it('renders a complete one-page PDF with its title', async () => {
        const pdf = await renderReceipt(RECEIPT_SAMPLE);

        expectCompletePdf(pdf);
        expect(pageCount(pdf)).toBe(1);
        expect(asLatin1(pdf)).toContain(`(Receipt ${RECEIPT_SAMPLE.receiptId})`);
    });

    it('produces identical bytes for identical input', async () => {
        const first = await renderReceipt(RECEIPT_SAMPLE);
        const second = await renderReceipt(RECEIPT_SAMPLE);

        expect(Buffer.compare(first, second)).toBe(0);
    });

    it('renders an unsettled no-show receipt with no departure', async () => {
        const noShow = {
            ...RECEIPT_SAMPLE,
            dwellMinutes: null,
            items: [
                { kind: 'NO_SHOW_FEE' as const, description: 'Missed slot', amountPaise: 150_000 },
            ],
            settlement: null,
        };

        expectCompletePdf(await renderReceipt(noShow));
    });
});

describe('renderStatement', () => {
    it('reconciles opening + lines to closing and returns running balances', () => {
        const rows = reconcileStatement(statementSample(3));

        expect(rows.map((row) => row.balancePaise)).toEqual([170_000, 140_000, 290_000]);
    });

    it('renders a short statement on one page with its title', async () => {
        const pdf = await renderStatement(statementSample(3));

        expectCompletePdf(pdf);
        expect(pageCount(pdf)).toBe(1);
        expect(asLatin1(pdf)).toContain(
            '(Statement 2026-11 Sahyadri Warehousing - Deccan Freight Lines)',
        );
    });

    it('prints a full Razorpay payment id without cutting it off', async () => {
        const paymentId = 'pay_MW9wMwQ7mKxW4z';
        const sample = statementSample(6);
        const lines = sample.lines.map((line) => {
            return line.kind === 'PAYMENT' ? { ...line, reference: paymentId } : line;
        });

        const text = drawnText(await renderStatement({ ...sample, lines }));

        expect(text).toContain(`${paymentId}\n`);
    });

    it('continues a long statement across several pages', async () => {
        const pdf = await renderStatement(statementSample(120));

        expectCompletePdf(pdf);
        expect(pageCount(pdf)).toBeGreaterThanOrEqual(3);
    });

    it('produces identical bytes for identical multi-page input', async () => {
        const first = await renderStatement(statementSample(120));
        const second = await renderStatement(statementSample(120));

        expect(Buffer.compare(first, second)).toBe(0);
    });

    it('refuses to render when closing is off by one paisa', async () => {
        const sample = statementSample(5);
        const unbalanced = { ...sample, closingBalancePaise: sample.closingBalancePaise + 1 };

        await expect(renderStatement(unbalanced)).rejects.toBeInstanceOf(DocumentInputError);
        await expect(renderStatement(unbalanced)).rejects.toMatchObject({
            reason: 'UNBALANCED_STATEMENT',
        });
    });

    it('rejects a fractional line amount', async () => {
        const sample = statementSample(2);
        const firstLine = sample.lines[0];

        if (firstLine === undefined) {
            throw new Error('sample must have lines');
        }

        const fractional = {
            ...sample,
            lines: [{ ...firstLine, deltaPaise: 45_000.5 }, ...sample.lines.slice(1)],
        };

        await expect(renderStatement(fractional)).rejects.toMatchObject({
            reason: 'INVALID_PAISE',
        });
    });
});
