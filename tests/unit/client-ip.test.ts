import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { clientIp, rateLimitAddress } from '../../src/http/client-ip.js';

const SECRET = 'edge-secret-edge-secret-edge-secret';
const VISITOR = '203.0.113.7';
const HOST_PROXY_SAW = '198.51.100.20';

const app = express();
app.set('trust proxy', 1);
app.get('/with-secret', (req, res) => {
    res.json({ ip: clientIp(req, SECRET) });
});
app.get('/no-secret', (req, res) => {
    res.json({ ip: clientIp(req, undefined) });
});

const askIp = async (path: string, headers: Record<string, string>): Promise<unknown> => {
    const response = await request(app)
        .get(path)
        .set({ 'X-Forwarded-For': HOST_PROXY_SAW, ...headers });

    return response.body.ip;
};

describe('clientIp', () => {
    it('believes the forwarded visitor address when the secret matches', async () => {
        const headers = { 'X-Edge-Client-IP': VISITOR, 'X-Edge-Secret': SECRET };

        expect(await askIp('/with-secret', headers)).toBe(VISITOR);
    });

    it('ignores a spoofed address with a wrong, short or missing secret', async () => {
        const wrong = { 'X-Edge-Client-IP': VISITOR, 'X-Edge-Secret': SECRET.replace('e', 'x') };
        const short = { 'X-Edge-Client-IP': VISITOR, 'X-Edge-Secret': 'x' };
        const missing = { 'X-Edge-Client-IP': VISITOR };

        expect(await askIp('/with-secret', wrong)).toBe(HOST_PROXY_SAW);
        expect(await askIp('/with-secret', short)).toBe(HOST_PROXY_SAW);
        expect(await askIp('/with-secret', missing)).toBe(HOST_PROXY_SAW);
    });

    it('never trusts the header when no secret is configured', async () => {
        const headers = { 'X-Edge-Client-IP': VISITOR, 'X-Edge-Secret': '' };

        expect(await askIp('/no-secret', headers)).toBe(HOST_PROXY_SAW);
    });

    it('ignores a value that is not an IP address, even from the proxy', async () => {
        const headers = { 'X-Edge-Client-IP': 'anything:else', 'X-Edge-Secret': SECRET };

        expect(await askIp('/with-secret', headers)).toBe(HOST_PROXY_SAW);
    });

    it('finds the same visitor behind two proxies, whatever they spoof or whichever edge they hit', async () => {
        const twoHopApp = express();
        twoHopApp.set('trust proxy', 2);
        twoHopApp.get('/', (req, res) => {
            res.json({ ip: clientIp(req, undefined) });
        });

        const chains = [
            `203.0.113.10, ${VISITOR}, 198.51.100.20`,
            `203.0.113.11, ${VISITOR}, 198.51.100.21`,
            `${VISITOR}, 198.51.100.20`,
        ];

        for (const chain of chains) {
            const response = await request(twoHopApp).get('/').set('X-Forwarded-For', chain);

            expect(response.body.ip).toBe(VISITOR);
        }
    });
});

describe('rateLimitAddress', () => {
    it('gives every address of one IPv6 /64 the same key, however it is written', () => {
        const sameNetwork = [
            '2001:db8:12:34::1',
            '2001:DB8:12:34:ffff:ffff:ffff:ffff',
            '2001:0db8:0012:0034:0000:0000:0000:0001',
            '2001:db8:12:34:a:b:192.0.2.1',
        ];

        for (const address of sameNetwork) {
            expect(rateLimitAddress(address)).toBe('2001:db8:12:34::/64');
        }

        expect(rateLimitAddress('2001:db8:12:35::1')).toBe('2001:db8:12:35::/64');
    });

    it('expands :: wherever it stands and drops a zone id', () => {
        expect(rateLimitAddress('::1')).toBe('0:0:0:0::/64');
        expect(rateLimitAddress('2001:db8::')).toBe('2001:db8:0:0::/64');
        expect(rateLimitAddress('2001::5:6:7:8:9')).toBe('2001:0:0:5::/64');
        expect(rateLimitAddress('fe80::1%en0')).toBe('fe80:0:0:0::/64');
    });

    it('counts an IPv4-mapped address as the IPv4 address it carries', () => {
        expect(rateLimitAddress('::ffff:1.2.3.4')).toBe('1.2.3.4');
        expect(rateLimitAddress('::ffff:102:304')).toBe('1.2.3.4');
        expect(rateLimitAddress('0:0:0:0:0:ffff:cb00:7107')).toBe('203.0.113.7');
    });

    it('leaves IPv4 addresses and unknown clients as they are', () => {
        expect(rateLimitAddress(VISITOR)).toBe(VISITOR);
        expect(rateLimitAddress('unknown')).toBe('unknown');
    });
});
