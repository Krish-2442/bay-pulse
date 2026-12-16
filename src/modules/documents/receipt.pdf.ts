import {
    formatDuration,
    formatFacilityDateTime,
    formatFacilityTime,
} from '../../infra/mail/templates/format.js';
import {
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
    drawSectionTitle,
    drawTableHeader,
    drawTableRow,
    pageBottom,
    type PdfColumn,
    type PdfField,
} from './pdf-document.js';
import {
    CHARGE_LABELS,
    DOOR_TYPE_LABELS,
    assertPaise,
    assertWholeNumber,
    formatInrFromPaise,
    type ChargeKind,
    type DoorType,
} from './pdf-text.js';

export type PaymentMethod = 'UPI' | 'CARD' | 'OTHER';

export interface ReceiptItem {
    kind: ChargeKind;
    description: string;
    /** Positive = charge to the carrier, negative = credit (detention, waiver). */
    amountPaise: number;
}

export interface ReceiptSettlement {
    method: PaymentMethod;
    gatewayPaymentId: string;
    capturedAt: string;
    amountPaise: number;
}

export interface ReceiptInput {
    receiptId: string;
    issuedAt: string;
    facilityName: string;
    timeZone: string;
    operatorName: string;
    carrierName: string;
    appointmentId: string;
    loadReference: string;
    doorCode: string;
    doorType: DoorType;
    startsAt: string;
    endsAt: string;
    /** Null when the truck never departed (no-show or cancellation). */
    dwellMinutes: number | null;
    freeMinutes: number;
    items: ReceiptItem[];
    settlement: ReceiptSettlement | null;
}

const ITEM_COLUMNS: PdfColumn[] = [
    { header: 'Item', width: 150, align: 'left', mono: false },
    { header: 'Details', width: 249, align: 'left', mono: false },
    { header: 'Amount', width: 100, align: 'right', mono: false },
];

const METHOD_LABELS: Record<PaymentMethod, string> = {
    UPI: 'UPI',
    CARD: 'Card',
    OTHER: 'Other',
};

const SETTLEMENT_BLOCK_HEIGHT = 110;

/** Sum of all items in paise; every amount and the total must be exact integers. */
export const receiptNetPaise = (items: ReceiptItem[]): number => {
    let net = 0;

    for (const [index, item] of items.entries()) {
        assertPaise(item.amountPaise, `items[${index}].amountPaise`);
        net += item.amountPaise;
    }

    assertPaise(net, 'net total');
    return net;
};

const receiptFields = (input: ReceiptInput): PdfField[] => {
    const zone = input.timeZone;
    const slot = `${formatFacilityDateTime(input.startsAt, zone)} to ${formatFacilityTime(input.endsAt, zone)}`;
    const free = formatDuration(input.freeMinutes);
    const dwell =
        input.dwellMinutes === null
            ? `No departure recorded (${free} free)`
            : `${formatDuration(input.dwellMinutes)} on site (${free} free)`;

    return [
        { label: 'Operator', value: input.operatorName },
        { label: 'Carrier', value: input.carrierName },
        { label: 'Issued', value: formatFacilityDateTime(input.issuedAt, zone) },
        { label: 'Appointment', value: input.appointmentId, mono: true },
        { label: 'Load reference', value: input.loadReference, mono: true },
        { label: 'Door', value: `${input.doorCode} - ${DOOR_TYPE_LABELS[input.doorType]}` },
        { label: 'Slot', value: slot },
        { label: 'Dwell time', value: dwell },
    ];
};

const drawItemsTable = (
    doc: PDFKit.PDFDocument,
    items: ReceiptItem[],
    netPaise: number,
    top: number,
): number => {
    let y = drawTableHeader(doc, ITEM_COLUMNS, top);

    if (items.length === 0) {
        y = drawTableRow(doc, ITEM_COLUMNS, ['No charges', '', formatInrFromPaise(0)], y, false);
    }

    for (const item of items) {
        if (y + TABLE_ROW_HEIGHT * 2 > pageBottom(doc)) {
            doc.addPage();
            y = drawTableHeader(doc, ITEM_COLUMNS, PAGE_MARGIN);
        }

        const cells = [
            CHARGE_LABELS[item.kind],
            item.description,
            formatInrFromPaise(item.amountPaise),
        ];
        y = drawTableRow(doc, ITEM_COLUMNS, cells, y, false);
    }

    const totalLabel = netPaise < 0 ? 'Net credit to carrier' : 'Net charges';
    return drawTableRow(doc, ITEM_COLUMNS, [totalLabel, '', formatInrFromPaise(netPaise)], y, true);
};

const drawSettlement = (doc: PDFKit.PDFDocument, input: ReceiptInput, top: number): void => {
    const settlement = input.settlement;

    if (settlement === null) {
        doc.font(PDF_FONTS.regular).fontSize(9.5).fillColor(PDF_COLORS.ink);
        drawParagraph(
            doc,
            'Not settled yet. These charges are added to the running balance between the carrier and the operator, and the next payment settles them.',
            top,
        );
        return;
    }

    const fields: PdfField[] = [
        { label: 'Amount paid', value: formatInrFromPaise(settlement.amountPaise) },
        { label: 'Method', value: METHOD_LABELS[settlement.method] },
        { label: 'Payment reference', value: settlement.gatewayPaymentId, mono: true },
        { label: 'Paid at', value: formatFacilityDateTime(settlement.capturedAt, input.timeZone) },
    ];
    drawFieldGrid(doc, fields, top, 2);
};

export const renderReceipt = async (input: ReceiptInput): Promise<Buffer> => {
    const netPaise = receiptNetPaise(input.items);
    assertWholeNumber(input.freeMinutes, 'freeMinutes', 0);

    if (input.dwellMinutes !== null) {
        assertWholeNumber(input.dwellMinutes, 'dwellMinutes', 0);
    }

    if (input.settlement !== null) {
        assertPaise(input.settlement.amountPaise, 'settlement.amountPaise');
    }

    const doc = createPdfDocument({
        title: `Receipt ${input.receiptId}`,
        subject: `Charges for load ${input.loadReference}`,
        createdAt: input.issuedAt,
    });

    let y = drawHeader(doc, {
        documentLabel: 'Receipt',
        title: input.facilityName,
        reference: `Receipt ${input.receiptId}`,
    });
    y = drawSectionTitle(doc, 'Parties and appointment', y);
    y = drawFieldGrid(doc, receiptFields(input), y, 2);
    y = drawSectionTitle(doc, 'Charges', y + 6);
    y = drawItemsTable(doc, input.items, netPaise, y);

    if (y + SETTLEMENT_BLOCK_HEIGHT > pageBottom(doc)) {
        doc.addPage();
        y = PAGE_MARGIN;
    }

    y = drawSectionTitle(doc, 'Settlement', y + 18);
    drawSettlement(doc, input, y);

    drawPageFooters(doc, `BayPulse receipt ${input.receiptId}`);

    const pdf = await collectPdfBuffer(doc);
    return pdf;
};
