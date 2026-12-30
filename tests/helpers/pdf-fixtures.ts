import { inflateSync } from 'node:zlib';

import type { GatePassInput } from '../../src/modules/documents/gate-pass.pdf.js';
import type { ChargeKind } from '../../src/modules/documents/pdf-text.js';
import type { ReceiptInput } from '../../src/modules/documents/receipt.pdf.js';
import type { StatementInput, StatementLine } from '../../src/modules/documents/statement.pdf.js';

export const APP_ORIGIN = 'http://localhost:5173';
export const IST = 'Asia/Kolkata';
export const APPOINTMENT_ID = '019ae2f4-6b1c-7d3e-8a5f-2c4b6d8e0f13';

export const GATE_PASS_SAMPLE: GatePassInput = {
    appOrigin: APP_ORIGIN,
    passId: '019ae3a1-0c2d-7e4f-9a1b-3c5d7e9f1a2b',
    issuedFor: 'RESCHEDULED',
    issuedAt: '2026-12-02T09:15:00.000Z',
    appointmentId: APPOINTMENT_ID,
    facilityName: 'Bhiwandi DC-1',
    timeZone: IST,
    carrierName: 'Deccan Freight Lines',
    loadReference: 'LR-4471',
    doorCode: 'D-03',
    doorType: 'DRY',
    palletCount: 18,
    startsAt: '2026-12-03T09:00:00.000Z',
    endsAt: '2026-12-03T10:00:00.000Z',
    graceMinutes: 30,
    isWalkIn: false,
};

export const RECEIPT_SAMPLE: ReceiptInput = {
    receiptId: '019ae4b7-5d6e-7f80-8b9c-4d5e6f708192',
    issuedAt: '2026-12-03T12:10:00.000Z',
    facilityName: 'Bhiwandi DC-1',
    timeZone: IST,
    operatorName: 'Sahyadri Warehousing',
    carrierName: 'Deccan Freight Lines',
    appointmentId: APPOINTMENT_ID,
    loadReference: 'LR-4471',
    doorCode: 'D-03',
    doorType: 'DRY',
    startsAt: '2026-12-03T09:00:00.000Z',
    endsAt: '2026-12-03T10:00:00.000Z',
    dwellMinutes: 165,
    freeMinutes: 120,
    items: [
        { kind: 'LUMPER', description: '18 pallets at INR 25.00 each', amountPaise: 45_000 },
        {
            kind: 'DETENTION',
            description: '3 blocks of 15 min over free time',
            amountPaise: -30_000,
        },
    ],
    settlement: {
        method: 'UPI',
        gatewayPaymentId: 'pay_R7Kq2mXa91',
        capturedAt: '2026-12-03T12:05:00.000Z',
        amountPaise: 15_000,
    },
};

interface StatementStep {
    kind: ChargeKind;
    description: string;
    deltaPaise: number;
}

// One of each ledger movement; signs match the carrier receivable (charges up, credits down)
const STATEMENT_STEPS: StatementStep[] = [
    { kind: 'LUMPER', description: 'Door D-03, 18 pallets', deltaPaise: 45_000 },
    { kind: 'DETENTION', description: '2 blocks over free time', deltaPaise: -30_000 },
    { kind: 'NO_SHOW_FEE', description: 'Missed 10:00 slot', deltaPaise: 150_000 },
    { kind: 'LATE_CANCEL_FEE', description: 'Cancelled 2 h before slot', deltaPaise: 75_000 },
    { kind: 'FEE_WAIVER', description: 'Waived by operator', deltaPaise: -75_000 },
    { kind: 'PAYMENT', description: 'UPI settlement', deltaPaise: -100_000 },
];

const STATEMENT_OPENING_PAISE = 125_000;
const MONTH_START_MS = Date.UTC(2026, 10, 1, 4, 30);
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

/** A balanced November statement with `lineCount` lines, five hours apart. */
export const statementSample = (lineCount: number): StatementInput => {
    const lines: StatementLine[] = [];
    let closing = STATEMENT_OPENING_PAISE;

    for (let index = 0; index < lineCount; index += 1) {
        const step = STATEMENT_STEPS[index % STATEMENT_STEPS.length];

        if (step === undefined) {
            throw new Error('STATEMENT_STEPS must not be empty');
        }

        const reference = step.kind === 'PAYMENT' ? `pay_R${9000 + index}` : `LR-${4400 + index}`;
        lines.push({
            occurredAt: new Date(MONTH_START_MS + index * FIVE_HOURS_MS).toISOString(),
            reference,
            kind: step.kind,
            description: step.description,
            deltaPaise: step.deltaPaise,
        });
        closing += step.deltaPaise;
    }

    return {
        recipient: 'CARRIER',
        operatorName: 'Sahyadri Warehousing',
        carrierName: 'Deccan Freight Lines',
        month: '2026-11',
        timeZone: IST,
        generatedAt: '2026-11-30T20:30:00.000Z',
        openingBalancePaise: STATEMENT_OPENING_PAISE,
        closingBalancePaise: closing,
        lines,
    };
};

/** Every string drawn on the pages: pdfkit writes text as hex inside Flate-compressed streams. */
export const drawnText = (pdf: Buffer): string => {
    const raw = pdf.toString('latin1');
    let text = '';

    for (const match of raw.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
        const compressed = Buffer.from(match[1] ?? '', 'latin1');
        const content = inflateSync(compressed).toString('latin1');

        for (const line of content.matchAll(/\[(.*?)\] TJ/g)) {
            const parts = [...(line[1] ?? '').matchAll(/<([0-9a-f]+)>/g)];
            const hex = parts.map((part) => part[1] ?? '').join('');
            text += `${Buffer.from(hex, 'hex').toString('latin1')}\n`;
        }
    }

    return text;
};
