import { formatFacilityDateTime, formatMonth } from '../../infra/mail/templates/format.js';
import {
    CONTENT_WIDTH,
    PAGE_MARGIN,
    PDF_COLORS,
    PDF_FONTS,
    TABLE_ROW_HEIGHT,
    collectPdfBuffer,
    createPdfDocument,
    drawFieldGrid,
    drawHeader,
    drawPageFooters,
    drawParagraph,
    drawRule,
    drawSectionTitle,
    drawTableHeader,
    drawTableRow,
    drawTextLine,
    pageBottom,
    type PdfColumn,
    type PdfField,
} from './pdf-document.js';
import {
    CHARGE_LABELS,
    DocumentInputError,
    assertPaise,
    formatInrFromPaise,
    formatShortDateTime,
    type ChargeKind,
} from './pdf-text.js';

export type StatementRecipient = 'OPERATOR' | 'CARRIER';

export interface StatementLine {
    occurredAt: string;
    /** Load reference or gateway payment id, printed in monospace. */
    reference: string;
    kind: ChargeKind;
    description: string;
    /** Change to what the carrier owes: positive = charge, negative = credit or payment. */
    deltaPaise: number;
}

export interface StatementInput {
    recipient: StatementRecipient;
    operatorName: string;
    carrierName: string;
    /** Billing month as yyyy-mm. */
    month: string;
    timeZone: string;
    generatedAt: string;
    /** Positive = the carrier owes the operator, negative = credit held for the carrier. */
    openingBalancePaise: number;
    closingBalancePaise: number;
    /** Chronological, oldest first. */
    lines: StatementLine[];
}

export interface StatementRow {
    line: StatementLine;
    balancePaise: number;
}

// Reference fits an 18-character Razorpay payment id; the widths add up to CONTENT_WIDTH.
const LINE_COLUMNS: PdfColumn[] = [
    { header: 'Date', width: 74, align: 'left', mono: false },
    { header: 'Reference', width: 106, align: 'left', mono: true },
    { header: 'Description', width: 135, align: 'left', mono: false },
    { header: 'Amount', width: 92, align: 'right', mono: false },
    { header: 'Balance', width: 92, align: 'right', mono: false },
];

const CLOSING_BLOCK_HEIGHT = 100;

/**
 * Checks opening + every line = closing in exact integer paise and returns each line's running balance.
 * A statement that is off by even one paisa is a wrong financial document, so it is rejected, never printed.
 */
export const reconcileStatement = (input: StatementInput): StatementRow[] => {
    assertPaise(input.openingBalancePaise, 'openingBalancePaise');
    assertPaise(input.closingBalancePaise, 'closingBalancePaise');

    const rows: StatementRow[] = [];
    let balance = input.openingBalancePaise;

    for (const [index, line] of input.lines.entries()) {
        assertPaise(line.deltaPaise, `lines[${index}].deltaPaise`);
        balance += line.deltaPaise;
        assertPaise(balance, `running balance after lines[${index}]`);
        rows.push({ line, balancePaise: balance });
    }

    if (balance !== input.closingBalancePaise) {
        const movement = balance - input.openingBalancePaise;
        throw new DocumentInputError(
            'UNBALANCED_STATEMENT',
            `Statement does not reconcile: opening ${input.openingBalancePaise} + lines ${movement} = ${balance} paise, but closing is ${input.closingBalancePaise} paise`,
        );
    }

    return rows;
};

const summaryFields = (input: StatementInput, period: string): PdfField[] => {
    const movement = input.closingBalancePaise - input.openingBalancePaise;

    return [
        { label: 'Operator', value: input.operatorName },
        { label: 'Carrier', value: input.carrierName },
        { label: 'Period', value: period },
        { label: 'Opening balance', value: formatInrFromPaise(input.openingBalancePaise) },
        { label: 'Net movement', value: formatInrFromPaise(movement) },
        { label: 'Closing balance', value: formatInrFromPaise(input.closingBalancePaise) },
        { label: 'Copy for', value: input.recipient === 'OPERATOR' ? 'Operator' : 'Carrier' },
        { label: 'Generated', value: formatFacilityDateTime(input.generatedAt, input.timeZone) },
        { label: 'Ledger lines', value: String(input.lines.length) },
    ];
};

const describeLine = (line: StatementLine): string => {
    const label = CHARGE_LABELS[line.kind];
    return line.description === '' ? label : `${label} - ${line.description}`;
};

const drawContinuationHeader = (
    doc: PDFKit.PDFDocument,
    input: StatementInput,
    period: string,
): number => {
    doc.font(PDF_FONTS.bold).fontSize(9).fillColor(PDF_COLORS.muted);
    drawTextLine(
        doc,
        `${period} statement - ${input.operatorName} and ${input.carrierName} (continued)`,
        {
            x: PAGE_MARGIN,
            y: PAGE_MARGIN,
            width: CONTENT_WIDTH,
        },
    );

    drawRule(doc, PAGE_MARGIN + 14);
    return PAGE_MARGIN + 24;
};

const drawLedgerLines = (
    doc: PDFKit.PDFDocument,
    input: StatementInput,
    rows: StatementRow[],
    period: string,
    top: number,
): number => {
    let y = drawTableHeader(doc, LINE_COLUMNS, top);
    const opening = formatInrFromPaise(input.openingBalancePaise);
    y = drawTableRow(doc, LINE_COLUMNS, ['', '', 'Opening balance', '', opening], y, true);

    for (const row of rows) {
        // Long statements continue on a new page with the column headings repeated
        if (y + TABLE_ROW_HEIGHT > pageBottom(doc)) {
            doc.addPage();
            y = drawContinuationHeader(doc, input, period);
            y = drawTableHeader(doc, LINE_COLUMNS, y);
        }

        const cells = [
            formatShortDateTime(row.line.occurredAt, input.timeZone),
            row.line.reference,
            describeLine(row.line),
            formatInrFromPaise(row.line.deltaPaise),
            formatInrFromPaise(row.balancePaise),
        ];
        y = drawTableRow(doc, LINE_COLUMNS, cells, y, false);
    }

    return y;
};

const balanceSentence = (input: StatementInput): string => {
    const closing = input.closingBalancePaise;

    if (closing > 0) {
        return `${input.carrierName} owes ${input.operatorName} ${formatInrFromPaise(closing)}.`;
    }

    if (closing < 0) {
        return `${input.operatorName} holds a credit of ${formatInrFromPaise(-closing)} for ${input.carrierName}.`;
    }

    return 'Nothing is owed by either side.';
};

const drawClosingBalance = (doc: PDFKit.PDFDocument, input: StatementInput, top: number): void => {
    let y = top + 12;

    if (y + CLOSING_BLOCK_HEIGHT > pageBottom(doc)) {
        doc.addPage();
        y = PAGE_MARGIN;
    }

    doc.rect(PAGE_MARGIN, y, CONTENT_WIDTH, 34).fill(PDF_COLORS.band);

    doc.font(PDF_FONTS.bold).fontSize(11).fillColor(PDF_COLORS.ink);
    drawTextLine(doc, 'Closing balance', {
        x: PAGE_MARGIN + 12,
        y: y + 12,
        width: CONTENT_WIDTH / 2,
    });
    drawTextLine(doc, formatInrFromPaise(input.closingBalancePaise), {
        x: PAGE_MARGIN,
        y: y + 12,
        width: CONTENT_WIDTH - 12,
        align: 'right',
    });

    doc.font(PDF_FONTS.regular).fontSize(8.5).fillColor(PDF_COLORS.muted);
    const below = drawParagraph(doc, balanceSentence(input), y + 46);
    drawParagraph(
        doc,
        'A positive balance is owed by the carrier to the operator. A negative balance, shown with a minus sign, is credit held for the carrier.',
        below + 4,
    );
};

export const renderStatement = async (input: StatementInput): Promise<Buffer> => {
    // Reconcile first: an unbalanced statement must fail before a single PDF byte exists
    const rows = reconcileStatement(input);
    const period = formatMonth(input.month);

    const doc = createPdfDocument({
        title: `Statement ${input.month} ${input.operatorName} - ${input.carrierName}`,
        subject: `Account statement for ${period}`,
        createdAt: input.generatedAt,
    });

    let y = drawHeader(doc, {
        documentLabel: 'Statement',
        title: `${period} statement`,
        reference: `${input.operatorName} and ${input.carrierName}`,
    });
    y = drawFieldGrid(doc, summaryFields(input, period), y, 3);
    y = drawSectionTitle(doc, 'Ledger lines', y + 6);
    y = drawLedgerLines(doc, input, rows, period, y);
    drawClosingBalance(doc, input, y);

    drawPageFooters(doc, `BayPulse statement ${input.month} - ${input.carrierName}`);

    const pdf = await collectPdfBuffer(doc);
    return pdf;
};
