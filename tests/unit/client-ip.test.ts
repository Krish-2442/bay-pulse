import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { clientIp } from '../../src/http/client-ip.js';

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
