import { createServer, type AddressInfo, type Server } from 'node:net';

import { createTransport } from 'nodemailer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    buildSmtpOptions,
    classifyMailError,
    composeEmail,
    sendMail,
    SMTP_TIMEOUTS,
    type MailFailureKind,
    type MailMessage,
} from '../../src/infra/mail/mailer.js';

interface ClassifyCase {
    name: string;
    error: unknown;
    kind: MailFailureKind;
}

const FROM = 'BayPulse <no-reply@baypulse.local>';

const VERIFY_MESSAGE: MailMessage = {
    template: 'verify-email',
    to: 'asha@sahyadri.example',
    data: { displayName: 'Asha Patil', verifyUrl: 'http://localhost:5173/verify-email?token=abc' },
};

const smtpError = (fields: Record<string, unknown>): Error =>
    Object.assign(new Error('SMTP failure'), fields);

const CLASSIFY_CASES: ClassifyCase[] = [
    { name: 'connect timeout', error: smtpError({ code: 'ETIMEDOUT' }), kind: 'transient' },
    { name: 'refused socket', error: smtpError({ code: 'ESOCKET' }), kind: 'transient' },
    {
        name: '421 service not available',
        error: smtpError({ code: 'EENVELOPE', responseCode: 421 }),
        kind: 'transient',
    },
    {
        name: '503 bad command sequence',
        error: smtpError({ code: 'EPROTOCOL', responseCode: 503 }),
        kind: 'transient',
    },
    {
        name: '550 mailbox unavailable',
        error: smtpError({ code: 'EENVELOPE', responseCode: 550 }),
        kind: 'permanent',
    },
    {
        name: '554 message rejected',
        error: smtpError({ code: 'EMESSAGE', responseCode: 554 }),
        kind: 'permanent',
    },
    {
        name: '535 bad credentials',
        error: smtpError({ code: 'EAUTH', responseCode: 535 }),
        kind: 'config',
    },
    { name: 'missing credentials', error: smtpError({ code: 'ENOAUTH' }), kind: 'config' },
    { name: 'a thrown string', error: 'boom', kind: 'transient' },
];

const listenSilently = async (): Promise<Server> => {
    // Accepts TCP connections and never speaks: a hung mail server, from the client's view.
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return server;
};

const portOf = (server: Server): number => (server.address() as AddressInfo).port;

const closeServer = (server: Server): Promise<void> =>
    new Promise((resolve) => {
        server.close(() => resolve());
    });

describe('SMTP transport options', () => {
    it('uses implicit TLS on 465 with explicit timeouts and a small pool', () => {
        const options = buildSmtpOptions({
            host: 'smtp.resend.com',
            port: 465,
            user: 'resend',
            pass: 'key',
        });

        expect(options).toMatchObject({
            pool: true,
            maxConnections: 3,
            secure: true,
            requireTLS: false,
            auth: { user: 'resend', pass: 'key' },
            connectionTimeout: SMTP_TIMEOUTS.connectionMs,
            greetingTimeout: SMTP_TIMEOUTS.greetingMs,
            socketTimeout: SMTP_TIMEOUTS.socketMs,
        });
        expect(SMTP_TIMEOUTS.connectionMs).toBeLessThanOrEqual(10_000);
    });

    it('forces STARTTLS before sending credentials on 587', () => {
        const options = buildSmtpOptions({
            host: 'smtp.resend.com',
            port: 587,
            user: 'resend',
            pass: 'key',
        });

        expect(options.secure).toBe(false);
        expect(options.requireTLS).toBe(true);
    });

    it('talks plain SMTP without credentials to Mailpit on 1025', () => {
        const options = buildSmtpOptions({ host: 'localhost', port: 1025 });

        expect(options.secure).toBe(false);
        expect(options.requireTLS).toBe(false);
        expect(options.auth).toBeUndefined();
    });
});

describe('SMTP error classification', () => {
    it.each(CLASSIFY_CASES)('treats $name as $kind', ({ error, kind }) => {
        expect(classifyMailError(error)).toBe(kind);
    });
});

describe('message delivery', () => {
    afterEach(() => {
        vi.doUnmock('nodemailer');
        vi.resetModules();
    });

    it('builds the full multipart message offline through the JSON transport', async () => {
        const transport = createTransport({ jsonTransport: true });
        const info = await transport.sendMail(composeEmail(VERIFY_MESSAGE, FROM));
        const sent = JSON.parse(info.message) as Record<string, unknown>;

        expect(sent.from).toEqual({ address: 'no-reply@baypulse.local', name: 'BayPulse' });
        expect(sent.to).toEqual([{ address: 'asha@sahyadri.example', name: '' }]);
        expect(sent.subject).toBe('Confirm your email address for BayPulse');
        expect(sent.text).toContain('http://localhost:5173/verify-email?token=abc');
        expect(sent.html).toContain('Welcome to BayPulse, Asha Patil');
        expect(info.messageId).toMatch(/^<.+@baypulse\.local>$/);
    });

    it('sends through the in-memory transport in tests, with no SMTP server running', async () => {
        await expect(sendMail(VERIFY_MESSAGE)).resolves.toBeUndefined();
    });

    it('gives up quickly on a server that accepts the connection but never greets', async () => {
        const server = await listenSilently();
        const timeouts = { connectionMs: 1_000, greetingMs: 300, socketMs: 1_000 };
        const options = buildSmtpOptions({ host: '127.0.0.1', port: portOf(server) }, timeouts);
        const transport = createTransport(options);
        const started = Date.now();

        const failure = await transport.verify().catch((error: unknown) => error);

        transport.close();
        await closeServer(server);
        expect(failure).toMatchObject({ code: 'ETIMEDOUT', command: 'CONN' });
        expect(Date.now() - started).toBeLessThan(2_000);
        expect(classifyMailError(failure)).toBe('transient');
    });

    it('reports a closed port as a transient socket error', async () => {
        const server = await listenSilently();
        const port = portOf(server);
        await closeServer(server);
        const transport = createTransport(buildSmtpOptions({ host: '127.0.0.1', port }));

        const failure = await transport.verify().catch((error: unknown) => error);

        transport.close();
        expect(failure).toMatchObject({ code: 'ESOCKET', command: 'CONN' });
        expect(classifyMailError(failure)).toBe('transient');
    });

    it('surfaces any delivery failure as 503, never as the raw SMTP error', async () => {
        vi.resetModules();
        const refused = smtpError({ code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' });
        vi.doMock('nodemailer', () => ({
            createTransport: () => ({
                sendMail: async () => {
                    throw refused;
                },
                close: () => undefined,
            }),
        }));
        const mailer = await import('../../src/infra/mail/mailer.js');

        await expect(mailer.sendMail(VERIFY_MESSAGE)).rejects.toMatchObject({
            name: 'AppError',
            code: 'DEPENDENCY_UNAVAILABLE',
            statusCode: 503,
        });
    });
});
