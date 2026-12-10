import { createTransport, type SMTPPoolOptions, type Transporter } from 'nodemailer';

import { env } from '../../config/env.js';
import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import { renderEmail, type MailMessage, type MailTemplate } from './templates/index.js';

export type { MailMessage, MailTemplate } from './templates/index.js';

export interface SmtpSettings {
    host: string;
    port: number;
    user?: string;
    pass?: string;
}

export interface SmtpTimeouts {
    connectionMs: number;
    greetingMs: number;
    socketMs: number;
}

export type PooledSmtpOptions = SMTPPoolOptions & { pool: true };

export interface OutgoingEmail {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
}

/**
 * transient: the server or network failed; the same message can succeed later.
 * permanent: the server refused this message for good (5xx), so a retry gets the same answer.
 * config: our credentials or settings are wrong; nothing succeeds until an operator fixes them.
 */
export type MailFailureKind = 'transient' | 'permanent' | 'config';

interface SmtpErrorFields {
    code?: string;
    command?: string;
    responseCode?: number;
    response?: string;
}

// Nodemailer's defaults are 2 min to connect, 30 s for the greeting and 10 min of socket
// silence; a request waiting on email must fail in seconds instead.
export const SMTP_TIMEOUTS: SmtpTimeouts = {
    connectionMs: 5_000,
    greetingMs: 5_000,
    socketMs: 15_000,
};

const CONFIG_ERROR_CODES = new Set(['EAUTH', 'ENOAUTH', 'ECONFIG', 'EOAUTH2']);

const logger = createLogger('mail');

export const buildSmtpOptions = (
    settings: SmtpSettings,
    timeouts: SmtpTimeouts = SMTP_TIMEOUTS,
): PooledSmtpOptions => {
    // 465 is TLS from the first byte; every other port starts plain and may upgrade via STARTTLS.
    const secure = settings.port === 465;
    let auth: SMTPPoolOptions['auth'];

    if (settings.user !== undefined) {
        auth = { user: settings.user, pass: settings.pass ?? '' };
    }

    return {
        pool: true,
        maxConnections: 3,
        maxMessages: 100,
        host: settings.host,
        port: settings.port,
        secure,
        // A password must never cross a plain socket, so authenticating forces STARTTLS.
        requireTLS: !secure && auth !== undefined,
        auth,
        tls: { minVersion: 'TLSv1.2' },
        connectionTimeout: timeouts.connectionMs,
        greetingTimeout: timeouts.greetingMs,
        socketTimeout: timeouts.socketMs,
    };
};

const createMailTransport = (): Transporter => {
    // Tests build the complete MIME message in memory; CI has no SMTP server to talk to.
    if (env.NODE_ENV === 'test') {
        return createTransport({ jsonTransport: true });
    }

    const settings: SmtpSettings = {
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
    };

    return createTransport(buildSmtpOptions(settings));
};

// createTransport opens no socket; the pool connects on the first send.
const transport = createMailTransport();

const readSmtpError = (error: unknown): SmtpErrorFields => {
    if (typeof error !== 'object' || error === null) {
        return {};
    }

    const fields: SmtpErrorFields = {};

    if ('code' in error && typeof error.code === 'string') {
        fields.code = error.code;
    }

    if ('command' in error && typeof error.command === 'string') {
        fields.command = error.command;
    }

    if ('responseCode' in error && typeof error.responseCode === 'number') {
        fields.responseCode = error.responseCode;
    }

    if ('response' in error && typeof error.response === 'string') {
        fields.response = error.response;
    }

    return fields;
};

export const classifyMailError = (error: unknown): MailFailureKind => {
    const { code, responseCode } = readSmtpError(error);

    if (code !== undefined && CONFIG_ERROR_CODES.has(code)) {
        return 'config';
    }

    // RFC 5321: 5yz is a permanent refusal, except 503 (bad command sequence), which a fresh
    // connection clears. 4yz replies, timeouts and dropped sockets are all worth a retry.
    if (responseCode !== undefined && responseCode >= 500 && responseCode !== 503) {
        return 'permanent';
    }

    return 'transient';
};

export const composeEmail = (message: MailMessage, from: string): OutgoingEmail => {
    const rendered = renderEmail(message);

    return {
        from,
        to: message.to,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
    };
};

const logDeliveryFailure = (error: unknown, template: MailTemplate): void => {
    const kind = classifyMailError(error);
    // Only protocol fields are logged; the rendered body may hold a single-use link.
    const details = { template, kind, ...readSmtpError(error) };

    if (kind === 'transient') {
        logger.warn(details, 'Email delivery failed, retry may succeed');
        return;
    }

    logger.error(details, 'Email delivery refused');
};

/**
 * Hands an already rendered email to the SMTP pool and returns its Message-ID. Failures reject
 * with the raw SMTP error, so the email worker can classify them and decide whether to retry.
 */
export const deliverEmail = async (
    email: OutgoingEmail,
    template: MailTemplate,
): Promise<string> => {
    try {
        const info = await transport.sendMail(email);
        const messageId = String(info.messageId);

        logger.info({ template, messageId }, 'Email sent');
        return messageId;
    } catch (error) {
        logDeliveryFailure(error, template);
        throw error;
    }
};

/**
 * Renders the template and sends it inside the request. Any delivery failure surfaces as a 503
 * DEPENDENCY_UNAVAILABLE, never as the raw SMTP error, so clients see one stable contract.
 */
export const sendMail = async (message: MailMessage): Promise<void> => {
    const email = composeEmail(message, env.MAIL_FROM);

    try {
        await deliverEmail(email, message.template);
    } catch {
        throw new AppError(
            'DEPENDENCY_UNAVAILABLE',
            'Email could not be sent, try again shortly',
            503,
        );
    }
};

/** Startup probe: connects, greets and authenticates without sending, then logs the outcome. */
export const verifyMailer = async (): Promise<void> => {
    const target = { host: env.SMTP_HOST, port: env.SMTP_PORT };

    try {
        await transport.verify();
        logger.info(target, 'SMTP server reachable');
    } catch (error) {
        const kind = classifyMailError(error);
        logger.warn({ ...target, kind, ...readSmtpError(error) }, 'SMTP server not reachable');
    }
};

/** Closes pooled SMTP connections; call it after HTTP draining so no send is cut off. */
export const closeMailer = (): void => {
    transport.close();
};
