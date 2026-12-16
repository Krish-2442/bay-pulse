import QRCode from 'qrcode';

import {
    addMinutes,
    formatFacilityDateTime,
    formatFacilityTime,
} from '../../infra/mail/templates/format.js';
import {
    CONTENT_WIDTH,
    PAGE_MARGIN,
    PDF_COLORS,
    PDF_FONTS,
    collectPdfBuffer,
    createPdfDocument,
    drawFieldGrid,
    drawHeader,
    drawPageFooters,
    drawParagraph,
    drawSectionTitle,
    drawTextLine,
    type PdfField,
} from './pdf-document.js';
import {
    DOOR_TYPE_LABELS,
    DocumentInputError,
    assertWholeNumber,
    type DoorType,
} from './pdf-text.js';

export type GatePassReason = 'CONFIRMED' | 'RESCHEDULED' | 'DOOR_CHANGED';

export interface GatePassInput {
    /** Web app origin only, for example "https://baypulse.example"; the QR link is built from it. */
    appOrigin: string;
    /** Id of the appointment event that issued this version of the pass. */
    passId: string;
    issuedFor: GatePassReason;
    issuedAt: string;
    appointmentId: string;
    facilityName: string;
    timeZone: string;
    carrierName: string;
    loadReference: string;
    doorCode: string;
    doorType: DoorType;
    palletCount: number;
    startsAt: string;
    endsAt: string;
    graceMinutes: number;
    isWalkIn: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QR_SIZE = 132;
const CARD_HEIGHT = 160;

const REASON_LABELS: Record<GatePassReason, string> = {
    CONFIRMED: 'Issued on booking',
    RESCHEDULED: 'Reissued after reschedule',
    DOOR_CHANGED: 'Reissued after door change',
};

/**
 * The only text inside the QR code: `<origin>/appointments?appointment=<id>`.
 * Printed passes travel through many hands, so the origin may not carry credentials,
 * a path, a query or a fragment that could smuggle a token onto paper.
 */
export const gatePassQrPayload = (appOrigin: string, appointmentId: string): string => {
    if (!URL.canParse(appOrigin)) {
        throw new DocumentInputError(
            'INVALID_APP_ORIGIN',
            `App origin is not a URL: "${appOrigin}"`,
        );
    }

    const origin = new URL(appOrigin);

    if (origin.protocol !== 'https:' && origin.protocol !== 'http:') {
        throw new DocumentInputError('INVALID_APP_ORIGIN', 'App origin must use http or https');
    }

    const hasExtras =
        origin.username !== '' ||
        origin.password !== '' ||
        origin.pathname !== '/' ||
        origin.search !== '' ||
        origin.hash !== '';

    if (hasExtras) {
        throw new DocumentInputError(
            'INVALID_APP_ORIGIN',
            'App origin must be a bare origin without credentials, path, query or fragment',
        );
    }

    if (!UUID_PATTERN.test(appointmentId)) {
        throw new DocumentInputError(
            'INVALID_APPOINTMENT_ID',
            `Appointment id must be a UUID, received "${appointmentId}"`,
        );
    }

    const link = new URL('/appointments', origin.origin);
    link.searchParams.set('appointment', appointmentId);
    return link.toString();
};

const drawDoorCard = (
    doc: PDFKit.PDFDocument,
    input: GatePassInput,
    qrPng: Buffer,
    top: number,
): number => {
    doc.lineWidth(1).roundedRect(PAGE_MARGIN, top, CONTENT_WIDTH, CARD_HEIGHT, 6);
    doc.stroke(PDF_COLORS.line);

    const left = PAGE_MARGIN + 18;
    const textWidth = CONTENT_WIDTH - QR_SIZE - 54;

    doc.font(PDF_FONTS.bold).fontSize(8).fillColor(PDF_COLORS.muted);
    drawTextLine(doc, 'DOCK DOOR', { x: left, y: top + 20, width: textWidth, spacing: 1 });

    doc.font(PDF_FONTS.monoBold).fontSize(44).fillColor(PDF_COLORS.ink);
    drawTextLine(doc, input.doorCode, { x: left, y: top + 36, width: textWidth });

    doc.font(PDF_FONTS.bold).fontSize(11).fillColor(PDF_COLORS.accent);
    drawTextLine(doc, DOOR_TYPE_LABELS[input.doorType], { x: left, y: top + 94, width: textWidth });

    doc.font(PDF_FONTS.regular).fontSize(9).fillColor(PDF_COLORS.muted);
    drawTextLine(doc, `Slot ${formatFacilityDateTime(input.startsAt, input.timeZone)}`, {
        x: left,
        y: top + 116,
        width: textWidth,
    });

    const qrX = PAGE_MARGIN + CONTENT_WIDTH - QR_SIZE - 12;
    doc.image(qrPng, qrX, top + 8, { width: QR_SIZE });

    doc.font(PDF_FONTS.regular).fontSize(7.5).fillColor(PDF_COLORS.muted);
    drawTextLine(doc, 'Scan at the gate', {
        x: qrX,
        y: top + QR_SIZE + 10,
        width: QR_SIZE,
        align: 'center',
    });

    return top + CARD_HEIGHT + 20;
};

const appointmentFields = (input: GatePassInput): PdfField[] => {
    const zone = input.timeZone;
    const checkInCloses = formatFacilityTime(addMinutes(input.startsAt, input.graceMinutes), zone);

    return [
        { label: 'Carrier', value: input.carrierName },
        { label: 'Load reference', value: input.loadReference, mono: true },
        { label: 'Slot starts', value: formatFacilityDateTime(input.startsAt, zone) },
        { label: 'Slot ends', value: formatFacilityTime(input.endsAt, zone) },
        {
            label: 'Check-in closes',
            value: input.isWalkIn ? 'Checked in on arrival' : checkInCloses,
        },
        { label: 'Pallets', value: String(input.palletCount) },
        { label: 'Booking type', value: input.isWalkIn ? 'Walk-in' : 'Scheduled' },
        { label: 'Time zone', value: zone },
        { label: 'Appointment', value: input.appointmentId, mono: true },
        { label: 'Pass ID', value: input.passId, mono: true },
    ];
};

const drawInstructions = (doc: PDFKit.PDFDocument, input: GatePassInput, top: number): void => {
    const checkInRule = input.isWalkIn
        ? 'This truck was checked in on arrival as a walk-in, so it can go straight to the dock door above.'
        : `Check-in closes ${input.graceMinutes} minutes after the slot starts. A truck that has not checked in by then is marked as a no-show, and the facility's no-show fee applies.`;

    const paragraphs = [
        'Show this pass at the gate. The gate clerk scans the QR code to open this appointment in BayPulse.',
        checkInRule,
        'Only the newest pass is valid. If the appointment is rescheduled or moved to another door, a new pass replaces this one.',
    ];

    doc.font(PDF_FONTS.regular).fontSize(9.5).fillColor(PDF_COLORS.ink);

    let y = top;

    for (const paragraph of paragraphs) {
        y = drawParagraph(doc, paragraph, y) + 6;
    }
};

export const renderGatePass = async (input: GatePassInput): Promise<Buffer> => {
    const qrPayload = gatePassQrPayload(input.appOrigin, input.appointmentId);
    assertWholeNumber(input.palletCount, 'palletCount', 1);
    assertWholeNumber(input.graceMinutes, 'graceMinutes', 0);

    // Level M restores about 15% damage (folds, smudges) and keeps the code easy to scan from paper
    const qrPng = await QRCode.toBuffer(qrPayload, {
        type: 'png',
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 256,
    });

    const doc = createPdfDocument({
        title: `Gate pass ${input.loadReference}`,
        subject: `Dock appointment at ${input.facilityName}`,
        createdAt: input.issuedAt,
    });

    let y = drawHeader(doc, {
        documentLabel: 'Gate pass',
        title: input.facilityName,
        reference: `${REASON_LABELS[input.issuedFor]} - ${formatFacilityDateTime(input.issuedAt, input.timeZone)}`,
    });
    y = drawDoorCard(doc, input, qrPng, y);
    y = drawSectionTitle(doc, 'Appointment', y);
    y = drawFieldGrid(doc, appointmentFields(input), y, 2);
    y = drawSectionTitle(doc, 'At the gate', y + 6);
    drawInstructions(doc, input, y);

    drawPageFooters(doc, `BayPulse gate pass ${input.passId}`);

    const pdf = await collectPdfBuffer(doc);
    return pdf;
};
