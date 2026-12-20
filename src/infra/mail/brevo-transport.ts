import type { MailFailureKind, OutgoingEmail } from './mailer.js';

export type FetchFn = typeof fetch;

export interface BrevoSettings {
    apiKey: string;
}

export interface Sender {
    name?: string;
    email: string;
}

export const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';
export const BREVO_ACCOUNT_URL = 'https://api.brevo.com/v3/account';
export const BREVO_TIMEOUT_MS = 10_000;

/** Carries the same failure kinds as SMTP errors, so the email worker's retry rules stay one. */
export class BrevoError extends Error {
    readonly kind: MailFailureKind;
    readonly status: number | null;

    constructor(kind: MailFailureKind, status: number | null, message: string) {
        super(message);
        this.name = 'BrevoError';
        this.kind = kind;
        this.status = status;
    }
}

// 429 and 5xx clear up on their own; 401/402/403 mean our key or account needs fixing.
export const classifyBrevoStatus = (status: number): MailFailureKind => {
    if (status === 429 || status >= 500) {
        return 'transient';
    }

    if (status === 401 || status === 402 || status === 403) {
        return 'config';
    }

    return 'permanent';
};

/** "BayPulse <no-reply@example.com>" or a bare address, split the way the API wants it. */
export const parseSender = (from: string): Sender => {
    const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);

    if (match === null) {
        return { email: from.trim() };
    }

    const name = (match[1] ?? '').trim();
    const email = (match[2] ?? '').trim();

    return name === '' ? { email } : { name, email };
};

const callBrevo = async (
    url: string,
    init: RequestInit,
    settings: BrevoSettings,
    fetchFn: FetchFn,
): Promise<Response> => {
    let response: Response;

    try {
        response = await fetchFn(url, {
            ...init,
            headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'api-key': settings.apiKey,
            },
            signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
        });
    } catch (error) {
        // DNS failure, refused connection or our own timeout: all worth another attempt.
        const reason = error instanceof Error ? error.message : String(error);
        throw new BrevoError('transient', null, `Brevo unreachable: ${reason}`);
    }

    if (!response.ok) {
        const kind = classifyBrevoStatus(response.status);
        throw new BrevoError(kind, response.status, `Brevo answered HTTP ${response.status}`);
    }

    return response;
};

/** Sends one email over HTTPS (port 443) and returns Brevo's message id. */
export const sendBrevoEmail = async (
    email: OutgoingEmail,
    settings: BrevoSettings,
    fetchFn: FetchFn = fetch,
): Promise<string> => {
    const body = {
        sender: parseSender(email.from),
        to: [{ email: email.to }],
        subject: email.subject,
        htmlContent: email.html,
        textContent: email.text,
    };

    const response = await callBrevo(
        BREVO_SEND_URL,
        { method: 'POST', body: JSON.stringify(body) },
        settings,
        fetchFn,
    );
    const answer: unknown = await response.json().catch(() => null);

    if (typeof answer === 'object' && answer !== null && 'messageId' in answer) {
        return String(answer.messageId);
    }

    return 'brevo-accepted';
};

/** Startup probe: a read-only account call proves the key works without sending anything. */
export const verifyBrevoAccount = async (
    settings: BrevoSettings,
    fetchFn: FetchFn = fetch,
): Promise<void> => {
    const response = await callBrevo(BREVO_ACCOUNT_URL, { method: 'GET' }, settings, fetchFn);
    await response.body?.cancel();
};
