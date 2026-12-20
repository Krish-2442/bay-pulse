import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import {
    isBlockedAddress,
    orderIpv4First,
    resolveWebhookTarget,
    sendToVettedTarget,
    webhookUrlPolicy,
    type LookupAll,
    type ResolvedAddress,
} from '../../src/modules/billing/ssrf-guard.js';
import {
    buildDeliveryHeaders,
    classifyDeliveryStatus,
    eventTypesFor,
} from '../../src/modules/billing/webhooks.service.js';

interface Received {
    headers: IncomingHttpHeaders;
    body: string;
}

const PRODUCTION = webhookUrlPolicy('production');
const DEVELOPMENT = webhookUrlPolicy('development');

const answers = (...list: ResolvedAddress[]): LookupAll => {
    return async () => list;
};

const servers: Server[] = [];

afterEach(async () => {
    for (const server of servers.splice(0)) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

const startReceiver = async (status: number, location?: string) => {
    const received: Received[] = [];
    const server = createServer((req, res) => {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (chunk: string) => {
            body += chunk;
        });
        req.on('end', () => {
            received.push({ headers: req.headers, body });
            res.writeHead(status, location === undefined ? {} : { Location: location }).end();
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);

    return { received, port: (server.address() as AddressInfo).port };
};

describe('blocked address ranges', () => {
    it.each([
        ['127.0.0.1', true],
        ['169.254.169.254', true],
        ['10.0.0.1', true],
        ['172.20.1.1', true],
        ['192.168.1.10', true],
        ['100.64.0.1', true],
        ['0.0.0.0', true],
        ['::1', true],
        ['fc00::1', true],
        ['fe80::1', true],
        ['::ffff:127.0.0.1', true],
        ['::ffff:169.254.169.254', true],
        ['not-an-ip', true],
        ['93.184.215.14', false],
        ['2606:4700:4700::1111', false],
    ])('%s blocked = %s', (address, expected) => {
        expect(isBlockedAddress(address)).toBe(expected);
    });
});

describe('webhook URL vetting', () => {
    it('orders vetted IPv4 addresses before IPv6, keeping resolver order inside a family', () => {
        const ordered = orderIpv4First([
            { address: '2606:4700:4700::1111', family: 6 },
            { address: '1.1.1.1', family: 4 },
            { address: '2606:4700:4700::1001', family: 6 },
            { address: '1.0.0.1', family: 4 },
        ]);

        expect(ordered.map((entry) => entry.address)).toEqual([
            '1.1.1.1',
            '1.0.0.1',
            '2606:4700:4700::1111',
            '2606:4700:4700::1001',
        ]);
    });

    it('accepts a public dual-stack host and returns IPv4 first', async () => {
        const lookup = answers(
            { address: '2606:4700:4700::1111', family: 6 },
            { address: '1.1.1.1', family: 4 },
        );

        const target = await resolveWebhookTarget(
            'https://hooks.example.com/in',
            PRODUCTION,
            lookup,
        );

        expect(target.url.hostname).toBe('hooks.example.com');
        expect(target.addresses[0]).toEqual({ address: '1.1.1.1', family: 4 });
    });

    it('refuses a host if any answer is private, so mixed records cannot sneak through', async () => {
        const lookup = answers(
            { address: '1.1.1.1', family: 4 },
            { address: '10.0.0.7', family: 4 },
        );

        await expect(
            resolveWebhookTarget('https://rebind.example.com/', PRODUCTION, lookup),
        ).rejects.toMatchObject({ reason: 'BLOCKED' });
    });

    it('refuses the metadata service, also spelled as IPv4-mapped IPv6', async () => {
        for (const url of [
            'http://169.254.169.254/latest/meta-data/',
            'http://[::ffff:169.254.169.254]/latest/meta-data/',
        ]) {
            await expect(resolveWebhookTarget(url, DEVELOPMENT)).rejects.toMatchObject({
                reason: 'BLOCKED',
            });
        }
    });

    it('allows loopback receivers only outside production, and never other private ranges', async () => {
        const local = await resolveWebhookTarget('http://127.0.0.1:9000/hooks', DEVELOPMENT);
        expect(local.addresses).toEqual([{ address: '127.0.0.1', family: 4 }]);

        await expect(
            resolveWebhookTarget('https://127.0.0.1:9000/hooks', PRODUCTION),
        ).rejects.toMatchObject({ reason: 'BLOCKED' });
        await expect(
            resolveWebhookTarget('http://192.168.1.10/hooks', DEVELOPMENT),
        ).rejects.toMatchObject({ reason: 'BLOCKED' });
    });

    it('requires https in production and refuses credentials and unresolvable hosts', async () => {
        const lookup = answers({ address: '1.1.1.1', family: 4 });
        const failing: LookupAll = async () => {
            throw new Error('getaddrinfo ENOTFOUND');
        };

        await expect(
            resolveWebhookTarget('http://hooks.example.com/', PRODUCTION, lookup),
        ).rejects.toMatchObject({ reason: 'PROTOCOL' });
        await expect(
            resolveWebhookTarget('https://user:pass@hooks.example.com/', PRODUCTION, lookup),
        ).rejects.toMatchObject({ reason: 'CREDENTIALS' });
        await expect(
            resolveWebhookTarget('https://nowhere.example.com/', PRODUCTION, failing),
        ).rejects.toMatchObject({ reason: 'UNRESOLVED' });
    });
});

describe('pinned delivery', () => {
    it('connects to the vetted IP while Host keeps the real hostname', async () => {
        const receiver = await startReceiver(204);
        // hooks.example can never resolve, so reaching the server proves DNS was not used again.
        const target = {
            url: new URL(`http://hooks.example:${receiver.port}/in`),
            addresses: [{ address: '127.0.0.1', family: 4 as const }],
        };

        const status = await sendToVettedTarget(target, {
            headers: { 'Content-Type': 'application/json' },
            body: '{"ok":true}',
            timeoutMs: 2_000,
        });

        expect(status).toBe(204);
        expect(receiver.received[0]?.headers.host).toBe(`hooks.example:${receiver.port}`);
        expect(receiver.received[0]?.body).toBe('{"ok":true}');
    });

    it('returns a redirect as a status instead of following it', async () => {
        const receiver = await startReceiver(302, 'http://169.254.169.254/');
        const target = {
            url: new URL(`http://127.0.0.1:${receiver.port}/in`),
            addresses: [{ address: '127.0.0.1', family: 4 as const }],
        };

        const status = await sendToVettedTarget(target, {
            headers: {},
            body: '{}',
            timeoutMs: 2_000,
        });

        expect(status).toBe(302);
        expect(classifyDeliveryStatus(status)).toBe('give-up');
        expect(receiver.received).toHaveLength(1);
    });
});

describe('outbound event rules', () => {
    it('signs timestamp and body with HMAC-SHA256', () => {
        const headers = buildDeliveryHeaders('evt-1', 'whsec_test', '{"a":1}', 1_766_000_000_123);
        const expected = createHmac('sha256', 'whsec_test')
            .update('1766000000.{"a":1}')
            .digest('hex');

        expect(headers['X-BayPulse-Timestamp']).toBe('1766000000');
        expect(headers['X-BayPulse-Signature']).toBe(`sha256=${expected}`);
        expect(headers['X-BayPulse-Event-Id']).toBe('evt-1');
    });

    it.each([
        [200, 'delivered'],
        [204, 'delivered'],
        [301, 'give-up'],
        [400, 'give-up'],
        [410, 'give-up'],
        [408, 'retry'],
        [429, 'retry'],
        [500, 'retry'],
        [503, 'retry'],
    ])('HTTP %i -> %s', (status, outcome) => {
        expect(classifyDeliveryStatus(status)).toBe(outcome);
    });

    it('maps appointment changes to the events receivers subscribe to', () => {
        expect(eventTypesFor('appointment.created', 'CONFIRMED')).toEqual([
            'CONFIRMED',
            'CHECKED_IN',
        ]);
        expect(eventTypesFor('appointment.status_changed', 'COMPLETED')).toEqual(['COMPLETED']);
        expect(eventTypesFor('appointment.status_changed', 'AT_DOOR')).toEqual([]);
        expect(eventTypesFor('appointment.rescheduled', 'CONFIRMED')).toEqual([]);
    });
});
