export interface RenderedEmail {
    subject: string;
    text: string;
    html: string;
}

export interface DetailRow {
    label: string;
    value: string;
}

export interface EmailAction {
    label: string;
    url: string;
}

/**
 * Everything a template supplies is plain text. Escaping happens only here, at the point where
 * text becomes HTML, so no individual template can forget it.
 */
export interface EmailContent {
    subject: string;
    preheader: string;
    heading: string;
    paragraphs: string[];
    details: DetailRow[];
    action?: EmailAction;
    footnote?: string;
}

const COLORS = {
    canvas: '#F1F5F9',
    card: '#F8FAFC',
    border: '#E2E8F0',
    text: '#0F172A',
    muted: '#475569',
    primary: '#0F766E',
    onPrimary: '#F8FAFC',
};

const FONT_STACK = "Inter, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const FOOTER = 'BayPulse · dock scheduling, yard operations and carrier billing';

const HTML_ESCAPES: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
};

export const escapeHtml = (value: string): string =>
    value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);

// Subjects are headers: a CR or LF inside user-supplied text must never start a new header line.
export const singleLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

// Only web links may appear in a button; this blocks javascript: and data: URLs at render time.
export const assertWebUrl = (value: string): string => {
    const url = new URL(value);

    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new Error(`Refusing to put a ${url.protocol} link in an email`);
    }

    return url.toString();
};

const renderParagraphsHtml = (paragraphs: string[]): string => {
    const style = `margin:0 0 16px;font-size:15px;line-height:24px;color:${COLORS.text};`;
    const rendered = paragraphs.map((text) => `<p style="${style}">${escapeHtml(text)}</p>`);
    return rendered.join('\n');
};

const renderDetailsHtml = (details: DetailRow[]): string => {
    if (details.length === 0) {
        return '';
    }

    const cell = `padding:8px 0;border-top:1px solid ${COLORS.border};font-size:14px;line-height:20px;`;
    const rows = details.map(
        (row) =>
            `<tr><td style="${cell}color:${COLORS.muted};width:40%;">${escapeHtml(row.label)}</td>` +
            `<td style="${cell}color:${COLORS.text};font-variant-numeric:tabular-nums;">` +
            `${escapeHtml(row.value)}</td></tr>`,
    );

    return [
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ',
        'style="border-collapse:collapse;margin:8px 0 24px;">',
        rows.join('\n'),
        '</table>',
    ].join('');
};

const renderActionHtml = (action: EmailAction | undefined): string => {
    if (action === undefined) {
        return '';
    }

    const style =
        `display:inline-block;padding:12px 20px;border-radius:6px;background:${COLORS.primary};` +
        `color:${COLORS.onPrimary};font-size:15px;font-weight:600;text-decoration:none;`;
    const href = escapeHtml(action.url);

    return [
        `<p style="margin:8px 0 16px;"><a href="${href}" style="${style}">`,
        `${escapeHtml(action.label)}</a></p>`,
        `<p style="margin:0 0 16px;font-size:13px;line-height:20px;color:${COLORS.muted};">`,
        `If the button does not work, open this link: <a href="${href}" `,
        `style="color:${COLORS.primary};word-break:break-all;">${href}</a></p>`,
    ].join('');
};

const renderFootnoteHtml = (footnote: string | undefined): string => {
    if (footnote === undefined) {
        return '';
    }

    const style = `margin:16px 0 0;font-size:13px;line-height:20px;color:${COLORS.muted};`;
    return `<p style="${style}">${escapeHtml(footnote)}</p>`;
};

const renderHtml = (content: EmailContent, action: EmailAction | undefined): string => {
    const heading =
        'margin:0 0 16px;font-size:20px;line-height:28px;font-weight:600;' +
        `color:${COLORS.text};`;
    const card =
        `max-width:560px;margin:0 auto;padding:32px;background:${COLORS.card};` +
        `border:1px solid ${COLORS.border};border-radius:8px;`;
    const body = `margin:0;padding:24px 12px;background:${COLORS.canvas};font-family:${FONT_STACK};`;

    return [
        '<!doctype html>',
        '<html lang="en"><head><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<meta name="color-scheme" content="light">',
        `<title>${escapeHtml(singleLine(content.subject))}</title></head>`,
        `<body style="${body}">`,
        // Hidden preview line that inbox lists show next to the subject.
        `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(content.preheader)}</div>`,
        `<div style="${card}">`,
        `<h1 style="${heading}">${escapeHtml(content.heading)}</h1>`,
        renderParagraphsHtml(content.paragraphs),
        renderDetailsHtml(content.details),
        renderActionHtml(action),
        renderFootnoteHtml(content.footnote),
        '</div>',
        `<p style="margin:16px 0 0;text-align:center;font-size:12px;color:${COLORS.muted};">`,
        `${escapeHtml(FOOTER)}</p>`,
        '</body></html>',
    ].join('\n');
};

const renderText = (content: EmailContent, action: EmailAction | undefined): string => {
    const blocks: string[] = [content.heading, ...content.paragraphs];

    if (content.details.length > 0) {
        const lines = content.details.map((row) => `${row.label}: ${row.value}`);
        blocks.push(lines.join('\n'));
    }

    if (action !== undefined) {
        blocks.push(`${action.label}: ${action.url}`);
    }

    if (content.footnote !== undefined) {
        blocks.push(content.footnote);
    }

    blocks.push(`-- \n${FOOTER}`);
    return `${blocks.join('\n\n')}\n`;
};

export const renderContent = (content: EmailContent): RenderedEmail => {
    let action: EmailAction | undefined;

    if (content.action !== undefined) {
        action = { label: content.action.label, url: assertWebUrl(content.action.url) };
    }

    return {
        subject: singleLine(content.subject),
        text: renderText(content, action),
        html: renderHtml(content, action),
    };
};
