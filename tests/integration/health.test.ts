import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import type { DependencyCheck, ReadinessProbe } from '../../src/http/health.js';
import { redactTicket } from '../../src/http/request-logger.js';
import { createLogger } from '../../src/shared/logger.js';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const healthy: DependencyCheck = async () => undefined;

const unreachable: DependencyCheck = async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:6379');
};

const buildApp = (readiness: Partial<ReadinessProbe> = {}, logger = createLogger('test')) =>
    createApp({
        logger,
        readiness: {
            isDraining: () => false,
            checks: { postgres: healthy, redis: healthy },
            ...readiness,
        },
    });

describe('GET /health', () => {
    it('returns 200 even when a dependency is down', async () => {
        const app = buildApp({ checks: { postgres: healthy, redis: unreachable } });

        const response = await request(app).get('/health');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true, data: { status: 'ok' } });
    });
});

describe('GET /ready', () => {
    it('returns 200 with every check passing', async () => {
        const response = await request(buildApp()).get('/ready');

        expect(response.status).toBe(200);
        expect(response.body.data).toEqual({
            status: 'ready',
            checks: { postgres: 'ok', redis: 'ok' },
        });
    });

    it('returns 503 and names the failing dependency', async () => {
        const app = buildApp({ checks: { postgres: healthy, redis: unreachable } });

        const response = await request(app).get('/ready');

        expect(response.status).toBe(503);
        expect(response.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
        expect(response.body.error.details).toEqual({ checks: { postgres: 'ok', redis: 'down' } });
    });

    it('returns 503 while draining even if dependencies are healthy', async () => {
        const app = buildApp({ isDraining: () => true });

        const response = await request(app).get('/ready');

        expect(response.status).toBe(503);
        expect(response.body.error.details).toEqual({ draining: true });
    });

    it('asks every client to drop its keep-alive connection while draining', async () => {
        // supertest sends Connection: close by default, so both requests ask for keep-alive explicitly.
        const serving = await request(buildApp()).get('/health').set('Connection', 'keep-alive');
        const draining = await request(buildApp({ isDraining: () => true }))
            .get('/health')
            .set('Connection', 'keep-alive');

        expect(serving.headers.connection).toBe('keep-alive');
        expect(draining.status).toBe(200);
        expect(draining.headers.connection).toBe('close');
    });
});

describe('error envelope', () => {
    it('returns NOT_FOUND with the request id for unknown routes', async () => {
        const response = await request(buildApp()).get('/api/v1/unknown');

        expect(response.status).toBe(404);
        expect(response.body).toEqual({
            success: false,
            error: {
                code: 'NOT_FOUND',
                message: 'Route GET /api/v1/unknown not found',
                requestId: response.headers['x-request-id'],
            },
        });
    });

    it('returns VALIDATION_FAILED for a malformed JSON body', async () => {
        const response = await request(buildApp())
            .post('/api/v1/unknown')
            .set('Content-Type', 'application/json')
            .send('{"broken":');

        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
    });
});

describe('X-Request-ID', () => {
    it('echoes a well-formed client id', async () => {
        const response = await request(buildApp()).get('/health').set('X-Request-ID', 'smoke-0001');

        expect(response.headers['x-request-id']).toBe('smoke-0001');
    });

    it('replaces malformed ids with a fresh UUIDv7', async () => {
        const app = buildApp();

        for (const incoming of ['short', 'has spaces in it', 'x'.repeat(65)]) {
            const response = await request(app).get('/health').set('X-Request-ID', incoming);

            expect(response.headers['x-request-id']).toMatch(UUID_V7);
        }
    });
});

describe('BigInt JSON serialization', () => {
    it('serializes safe integers as numbers on both sides of zero', () => {
        const json = JSON.stringify({ credit: -250_000n, due: 299_900n });

        expect(json).toBe('{"credit":-250000,"due":299900}');
    });

    it('keeps the exact safe-integer bounds as numbers', () => {
        const bounds = [BigInt(Number.MIN_SAFE_INTEGER), BigInt(Number.MAX_SAFE_INTEGER)];

        expect(JSON.stringify(bounds)).toBe('[-9007199254740991,9007199254740991]');
    });

    it('serializes values just beyond either bound as exact strings', () => {
        const beyond = [BigInt(Number.MIN_SAFE_INTEGER) - 1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n];

        expect(JSON.stringify(beyond)).toBe('["-9007199254740992","9007199254740992"]');
    });
});

describe('request log redaction', () => {
    it('masks ticket query values in URLs', () => {
        const url = redactTicket('/api/v1/stream/org?since=5&ticket=abc123');

        expect(url).toBe('/api/v1/stream/org?since=5&ticket=[Redacted]');
    });

    it('never writes the raw ticket to request logs', async () => {
        const lines: string[] = [];
        const logger = createLogger('test', {
            level: 'info',
            destination: { write: (line: string) => lines.push(line) },
        });

        await request(buildApp({}, logger)).get('/api/v1/stream/org?ticket=secret-ticket-value');

        await vi.waitFor(() => expect(lines.length).toBeGreaterThan(0));
        expect(lines.join('')).not.toContain('secret-ticket-value');
        expect(lines.join('')).toContain('ticket=[Redacted]');
    });
});
