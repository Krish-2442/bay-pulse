import PDFDocument from 'pdfkit';

import { parseInstant, sanitizePdfText } from './pdf-text.js';

export const PDF_FONTS = {
    regular: 'Helvetica',
    bold: 'Helvetica-Bold',
    mono: 'Courier',
    monoBold: 'Courier-Bold',
};

// Printed documents always use the light palette (warm-stone neutrals, spruce accent); all of it reads in greyscale
export const PDF_COLORS = {
    ink: '#2B2723',
    muted: '#6B635B',
    line: '#D6D0C6',
    band: '#F2EFE9',
    accent: '#1F5B56',
};

const A4_WIDTH = 595.28;
const PAGE_BOTTOM_MARGIN = 64;
const CELL_PADDING = 6;
const FIELD_ROW_HEIGHT = 34;
const FOOTER_OFFSET = 40;
const ELLIPSIS = '...';

export const PAGE_MARGIN = 48;
export const CONTENT_WIDTH = A4_WIDTH - PAGE_MARGIN * 2;
export const TABLE_ROW_HEIGHT = 18;

export interface PdfMetadata {
    title: string;
    subject: string;
    /** ISO instant from the input data; it becomes the PDF creation date. */
    createdAt: string;
}

export interface PdfHeader {
    documentLabel: string;
    title: string;
    reference: string;
}

export interface PdfField {
    label: string;
    value: string;
    mono?: boolean;
}

export interface PdfColumn {
    header: string;
    width: number;
    align: 'left' | 'right';
    mono: boolean;
}

export interface TextLine {
    x: number;
    y: number;
    width: number;
    align?: 'left' | 'right' | 'center';
    spacing?: number;
}

export const createPdfDocument = (metadata: PdfMetadata): PDFKit.PDFDocument => {
    // Dates come from the input, never the clock, so the same input always produces the same bytes
    const createdAt = parseInstant(metadata.createdAt, 'createdAt');

    return new PDFDocument({
        size: 'A4',
        margins: {
            top: PAGE_MARGIN,
            right: PAGE_MARGIN,
            bottom: PAGE_BOTTOM_MARGIN,
            left: PAGE_MARGIN,
        },
        // Pages stay in memory until end(), so footers can print "Page X of Y"
        bufferPages: true,
        info: {
            Title: sanitizePdfText(metadata.title),
            Subject: sanitizePdfText(metadata.subject),
            Author: 'BayPulse',
            Creator: 'BayPulse',
            CreationDate: createdAt,
            ModDate: createdAt,
        },
    });
};

/** Finishes the document and joins its streamed chunks into one in-memory PDF. */
export const collectPdfBuffer = (doc: PDFKit.PDFDocument): Promise<Buffer> => {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];

        doc.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
        });
        doc.on('end', () => {
            resolve(Buffer.concat(chunks));
        });
        doc.on('error', (error: Error) => {
            reject(error);
        });

        // end() only after the listeners exist, otherwise early chunks would be emitted to nobody
        doc.end();
    });
};

/** Sanitizes text and shortens it with "..." until it fits the width in the current font. */
export const fitText = (
    doc: PDFKit.PDFDocument,
    value: string,
    maxWidth: number,
    spacing = 0,
): string => {
    const text = sanitizePdfText(value);

    if (doc.widthOfString(text, { characterSpacing: spacing }) <= maxWidth) {
        return text;
    }

    let end = text.length;

    while (
        end > 0 &&
        doc.widthOfString(`${text.slice(0, end)}${ELLIPSIS}`, { characterSpacing: spacing }) >
            maxWidth
    ) {
        end -= 1;
    }

    return `${text.slice(0, end).trimEnd()}${ELLIPSIS}`;
};

/**
 * Draws one line of text at an exact position.
 * Alignment is computed here instead of with PDFKit's `width` option: without a width PDFKit
 * skips its line wrapper, so a line near the page bottom can never trigger an automatic new page.
 */
export const drawTextLine = (doc: PDFKit.PDFDocument, value: string, line: TextLine): void => {
    const spacing = line.spacing ?? 0;
    const text = fitText(doc, value, line.width, spacing);
    const free = line.width - doc.widthOfString(text, { characterSpacing: spacing });

    let x = line.x;

    if (line.align === 'right') {
        x += free;
    }

    if (line.align === 'center') {
        x += free / 2;
    }

    doc.text(text, x, line.y, { lineBreak: false, characterSpacing: spacing });
};

/** Wrapped body text across the content width; returns the y position below it. */
export const drawParagraph = (doc: PDFKit.PDFDocument, value: string, top: number): number => {
    doc.text(sanitizePdfText(value), PAGE_MARGIN, top, { width: CONTENT_WIDTH, lineGap: 2 });
    return doc.y;
};

export const drawRule = (doc: PDFKit.PDFDocument, y: number): void => {
    doc.lineWidth(0.75)
        .moveTo(PAGE_MARGIN, y)
        .lineTo(PAGE_MARGIN + CONTENT_WIDTH, y)
        .stroke(PDF_COLORS.line);
};

export const pageBottom = (doc: PDFKit.PDFDocument): number => {
    return doc.page.height - doc.page.margins.bottom;
};

/** Accent bar, wordmark, document label, title and a monospace reference line. */
export const drawHeader = (doc: PDFKit.PDFDocument, header: PdfHeader): number => {
    doc.rect(0, 0, doc.page.width, 6).fill(PDF_COLORS.accent);

    doc.font(PDF_FONTS.bold).fontSize(11).fillColor(PDF_COLORS.accent);
    drawTextLine(doc, 'BayPulse', { x: PAGE_MARGIN, y: 28, width: CONTENT_WIDTH / 2 });

    doc.font(PDF_FONTS.bold).fontSize(9).fillColor(PDF_COLORS.muted);
    drawTextLine(doc, header.documentLabel.toUpperCase(), {
        x: PAGE_MARGIN,
        y: 30,
        width: CONTENT_WIDTH,
        align: 'right',
        spacing: 1.2,
    });

    doc.font(PDF_FONTS.bold).fontSize(20).fillColor(PDF_COLORS.ink);
    drawTextLine(doc, header.title, { x: PAGE_MARGIN, y: 54, width: CONTENT_WIDTH });

    doc.font(PDF_FONTS.mono).fontSize(9).fillColor(PDF_COLORS.muted);
    drawTextLine(doc, header.reference, { x: PAGE_MARGIN, y: 84, width: CONTENT_WIDTH });

    drawRule(doc, 102);
    return 118;
};

export const drawSectionTitle = (doc: PDFKit.PDFDocument, title: string, top: number): number => {
    doc.font(PDF_FONTS.bold).fontSize(8).fillColor(PDF_COLORS.accent);
    drawTextLine(doc, title.toUpperCase(), {
        x: PAGE_MARGIN,
        y: top,
        width: CONTENT_WIDTH,
        spacing: 1,
    });

    drawRule(doc, top + 13);
    return top + 22;
};

/** Label-over-value pairs laid out left to right, `columns` per row. */
export const drawFieldGrid = (
    doc: PDFKit.PDFDocument,
    fields: PdfField[],
    top: number,
    columns: number,
): number => {
    const columnWidth = CONTENT_WIDTH / columns;
    const valueWidth = columnWidth - 12;

    for (const [index, field] of fields.entries()) {
        const x = PAGE_MARGIN + (index % columns) * columnWidth;
        const y = top + Math.floor(index / columns) * FIELD_ROW_HEIGHT;

        doc.font(PDF_FONTS.bold).fontSize(7).fillColor(PDF_COLORS.muted);
        drawTextLine(doc, field.label.toUpperCase(), { x, y, width: valueWidth, spacing: 0.6 });

        const valueFont = field.mono === true ? PDF_FONTS.mono : PDF_FONTS.regular;
        doc.font(valueFont).fontSize(10).fillColor(PDF_COLORS.ink);
        drawTextLine(doc, field.value, { x, y: y + 11, width: valueWidth });
    }

    const rows = Math.ceil(fields.length / columns);
    return top + rows * FIELD_ROW_HEIGHT + 4;
};

export const drawTableHeader = (
    doc: PDFKit.PDFDocument,
    columns: PdfColumn[],
    top: number,
): number => {
    doc.rect(PAGE_MARGIN, top, CONTENT_WIDTH, TABLE_ROW_HEIGHT).fill(PDF_COLORS.band);
    doc.font(PDF_FONTS.bold).fontSize(7.5).fillColor(PDF_COLORS.muted);

    let x = PAGE_MARGIN;

    for (const column of columns) {
        drawTextLine(doc, column.header.toUpperCase(), {
            x: x + CELL_PADDING,
            y: top + 6,
            width: column.width - CELL_PADDING * 2,
            align: column.align,
            spacing: 0.5,
        });
        x += column.width;
    }

    return top + TABLE_ROW_HEIGHT;
};

const cellFont = (mono: boolean, emphasis: boolean): string => {
    if (mono) {
        return emphasis ? PDF_FONTS.monoBold : PDF_FONTS.mono;
    }

    return emphasis ? PDF_FONTS.bold : PDF_FONTS.regular;
};

export const drawTableRow = (
    doc: PDFKit.PDFDocument,
    columns: PdfColumn[],
    cells: string[],
    top: number,
    emphasis: boolean,
): number => {
    let x = PAGE_MARGIN;

    for (const [index, column] of columns.entries()) {
        doc.font(cellFont(column.mono, emphasis)).fontSize(8.5).fillColor(PDF_COLORS.ink);
        drawTextLine(doc, cells[index] ?? '', {
            x: x + CELL_PADDING,
            y: top + 5,
            width: column.width - CELL_PADDING * 2,
            align: column.align,
        });
        x += column.width;
    }

    drawRule(doc, top + TABLE_ROW_HEIGHT);
    return top + TABLE_ROW_HEIGHT;
};

/** Writes "label ... Page X of Y" on every buffered page; call once, after all content. */
export const drawPageFooters = (doc: PDFKit.PDFDocument, label: string): void => {
    const range = doc.bufferedPageRange();

    for (let index = 0; index < range.count; index += 1) {
        doc.switchToPage(range.start + index);

        const y = doc.page.height - FOOTER_OFFSET;
        drawRule(doc, y - 8);

        doc.font(PDF_FONTS.regular).fontSize(7.5).fillColor(PDF_COLORS.muted);
        drawTextLine(doc, label, { x: PAGE_MARGIN, y, width: CONTENT_WIDTH * 0.7 });
        drawTextLine(doc, `Page ${index + 1} of ${range.count}`, {
            x: PAGE_MARGIN,
            y,
            width: CONTENT_WIDTH,
            align: 'right',
        });
    }
};
