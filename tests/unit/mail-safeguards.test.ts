import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    BREVO_ACCOUNT_URL,
    BREVO_SEND_URL,
    BrevoError,
    classifyBrevoStatus,
    parseSender,
    sendBrevoEmail,
    type FetchFn,
} from '../../src/infra/mail/brevo-transport.js';
import { dailyCapFor, mailCounterKey } from '../../src/infra/mail/mail-quota.js';
import {
    classifyMailError,
    isReservedRecipient,
    selectMailTransport,
    type OutgoingEmail,
} from '../../src/infra/mail/mailer.js';

const EMAIL: OutgoingEmail = {
    from: 'BayPulse <no-reply@baypulse.local>',
    to: 'ops@baypulse.in',
    subject: 'Your gate pass',
    text: 'Plain text body',
    html: '<p>HTML body</p>',
};

const SETTINGS = { apiKey: 'xkeysib-test-key' };

const brevoAnswer = (status: number, body: unknown = { messageId: '<abc@smtp-relay>' }) => {
    return vi.fn<FetchFn>(async () => {
        return new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
        });
    });
};

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('reserved recipient domains', () => {
    it.each([
        ['asha@sahyadri.example', true],
        ['clerk@bhiwandi.test', true],
        ['nobody@x.invalid', true],
        ['dev@localhost', true],
        ['DEV@App.LOCALHOST.', true],
        ['ops@baypulse.in', false],
        ['owner@example.com', false],
        ['ops@testing.io', false],
    ])('%s reserved = %s', (address, expected) => {
        expect(isReservedRecipient(address)).toBe(expected);
    });
});

describe('daily mail limit headroom', () => {
    it('keeps the last 20% of the limit for verification emails', () => {
        expect(dailyCapFor('verify-email', 280)).toBe(280);
        expect(dailyCapFor('appointment-reminder', 280)).toBe(224);
        expect(dailyCapFor('monthly-statement', 10)).toBe(8);
        expect(dailyCapFor('verify-email', 10)).toBe(10);
    });

    it('counts per UTC day', () => {
        expect(mailCounterKey(new Date('2026-12-19T23:59:59.000Z'))).toBe('mail:sent:2026-12-19');
        expect(mailCounterKey(new Date('2026-12-20T00:00:00.000Z'))).toBe('mail:sent:2026-12-20');
    });
});

describe('Brevo HTTPS transport', () => {
    it('posts one JSON email with the api-key header and returns the message id', async () => {
        const fetchMock = brevoAnswer(201);

        const messageId = await sendBrevoEmail(EMAIL, SETTINGS, fetchMock);
        const [url, init] = fetchMock.mock.calls[0] ?? [];
        const headers = (init?.headers ?? {}) as Record<string, string>;

        expect(messageId).toBe('<abc@smtp-relay>');
        expect(url).toBe(BREVO_SEND_URL);
        expect(init?.method).toBe('POST');
        expect(headers['api-key']).toBe(SETTINGS.apiKey);
        expect(JSON.parse(String(init?.body))).toEqual({
            sender: { name: 'BayPulse', email: 'no-reply@baypulse.local' },
            to: [{ email: 'ops@baypulse.in' }],
            subject: 'Your gate pass',
            htmlContent: '<p>HTML body</p>',
            textContent: 'Plain text body',
        });
    });

    it.each([
        [429, 'transient'],
        [500, 'transient'],
        [503, 'transient'],
        [400, 'permanent'],
        [401, 'config'],
        [402, 'config'],
        [403, 'config'],
    ])('HTTP %i -> %s, the same kinds the email worker retries on', async (status, kind) => {
        expect(classifyBrevoStatus(status)).toBe(kind);

        const failure = await sendBrevoEmail(EMAIL, SETTINGS, brevoAnswer(status)).catch(
            (error: unknown) => error,
        );

        expect(failure).toBeInstanceOf(BrevoError);
        expect(classifyMailError(failure)).toBe(kind);
    });

    it('treats a network failure as transient', async () => {
        const offline = vi.fn<FetchFn>(async () => {
            throw new TypeError('fetch failed');
        });

        const failure = await sendBrevoEmail(EMAIL, SETTINGS, offline).catch(
            (error: unknown) => error,
        );

        expect(classifyMailError(failure)).toBe('transient');
    });

    it('splits sender strings the way the API expects', () => {
        expect(parseSender('BayPulse <no-reply@baypulse.in>')).toEqual({
            name: 'BayPulse',
            email: 'no-reply@baypulse.in',
        });
        expect(parseSender('"Bay Pulse" <a@b.in>')).toEqual({ name: 'Bay Pulse', email: 'a@b.in' });
        expect(parseSender('no-reply@baypulse.in')).toEqual({ email: 'no-reply@baypulse.in' });
    });
});

describe('transport selection', () => {
    it('always uses the in-memory transport in tests', () => {
        expect(selectMailTransport('test', 'brevo')).toBe('json');
        expect(selectMailTransport('production', 'brevo')).toBe('brevo');
        expect(selectMailTransport('development', 'smtp')).toBe('smtp');
    });

    it('brevo mode probes and sends over HTTPS and has no SMTP pool to close', async () => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('MAIL_TRANSPORT', 'brevo');
        vi.stubEnv('BREVO_API_KEY', SETTINGS.apiKey);
        const fetchMock = brevoAnswer(200);
        vi.stubGlobal('fetch', fetchMock);

        // A fresh module graph, so env.ts re-reads the stubbed variables.
        vi.resetModules();
        const mailer = await import('../../src/infra/mail/mailer.js');

        await mailer.verifyMailer();
        const messageId = await mailer.deliverEmail(EMAIL, 'booking-confirmation');

        expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
            BREVO_ACCOUNT_URL,
            BREVO_SEND_URL,
        ]);
        expect(messageId).toBe('<abc@smtp-relay>');
        expect(() => mailer.closeMailer()).not.toThrow();
    });

    it('suppresses reserved recipients only when the switch is on', async () => {
        vi.stubEnv('MAIL_SUPPRESS_RESERVED_DOMAINS', 'true');
        vi.resetModules();
        const mailer = await import('../../src/infra/mail/mailer.js');

        const suppressed = await mailer.deliverEmail(
            { ...EMAIL, to: 'asha@sahyadri.example' },
            'verify-email',
        );
        const delivered = await mailer.deliverEmail(EMAIL, 'verify-email');

        expect(suppressed).toBe(mailer.SUPPRESSED_MESSAGE_ID);
        expect(delivered).not.toBe(mailer.SUPPRESSED_MESSAGE_ID);
    });
});
