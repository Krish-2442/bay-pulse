import { randomUUID } from 'node:crypto';

import express, { type Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { errorHandler } from '../../src/http/error-handler.js';
import { requestId } from '../../src/http/request-id.js';
import { idempotency } from '../../src/infra/redis/idempotency.middleware.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { getCallerOrgId, requireAuth } from '../../src/modules/identity/auth.middleware.js';
import { AppError } from '../../src/shared/app-error.js';
import {
    callerFor,
    createGate,
    createOrganization,
    waitFor,
    whileRedisDown,
    type Caller,
    type Gate,
} from '../helpers/redis-fixtures.js';

type Outcome = 'created' | 'conflict' | 'crash';

// What the next handler run does; each test sets it, the handler consumes it.
let executions = 0;
let nextOutcomes: Outcome[] = [];
let hold: Gate | null = null;

const buildApp = (): Express => {
    const app = express();

    app.use(requestId);
    app.use(express.json());
    app.post('/orders/:orderId', requireAuth, idempotency(getCallerOrgId), async (req, res) => {
        executions += 1;
        const outcome = nextOutcomes.shift() ?? 'created';

        if (hold !== null) {
            await hold.promise;
        }

        if (outcome === 'crash') {
            throw new Error('Simulated crash before commit');
        }

        if (outcome === 'conflict') {
            throw new AppError('SLOT_UNAVAILABLE', 'That slot was just taken', 409);
        }

        res.status(201).json({ success: true, data: { orderId: req.params.orderId, executions } });
    });
    app.use(errorHandler);

    return app;
};

const app = buildApp();
let operator: Caller;

beforeAll(async () => {
    await redis.connect();
    operator = await callerFor(await createOrganization('OPERATOR'), 'OPERATOR_ADMIN');
});

afterAll(async () => {
    await closeRedis();
});

beforeEach(() => {
    executions = 0;
    nextOutcomes = [];
    hold = null;
});

const order = { pallets: 12, load: { ref: 'PO-7781', reefer: true } };

const send = (key: string, body: object = order, caller: Caller = operator, orderId = 'A-1') => {
    return request(app)
        .post(`/orders/${orderId}`)
        .set('Authorization', caller.bearer)
        .set('Idempotency-Key', key)
        .send(body);
};

const storedRecord = async (caller: Caller, key: string): Promise<Record<string, unknown>> => {
    const stored = await redis.get(`idem:${caller.claims.orgId}:${key}`);
    return stored === null ? {} : JSON.parse(stored);
};

describe('idempotency middleware', () => {
    it('runs a request once and replays the saved response for 24 hours', async () => {
        const key = randomUUID();

        const first = await send(key);
        const retry = await send(key);
        const record = await storedRecord(operator, key);
        const ttl = await redis.ttl(`idem:${operator.claims.orgId}:${key}`);

        expect(first.status).toBe(201);
        expect(first.headers['idempotent-replayed']).toBeUndefined();
        expect(retry.status).toBe(201);
        expect(retry.headers['idempotent-replayed']).toBe('true');
        expect(retry.body).toEqual(first.body);
        expect(executions).toBe(1);
        expect(record).toMatchObject({ state: 'DONE', status: 201 });
        expect(ttl).toBeGreaterThan(86_390);
    });

    it('replays a retry whose JSON keys arrive in a different order', async () => {
        const key = randomUUID();

        await send(key, { pallets: 12, load: { ref: 'PO-7781', reefer: true } });
        const retry = await send(key, { load: { reefer: true, ref: 'PO-7781' }, pallets: 12 });

        expect(retry.headers['idempotent-replayed']).toBe('true');
        expect(executions).toBe(1);
    });

    it('refuses the same key for a different body or route param with 422', async () => {
        const key = randomUUID();

        await send(key);
        const otherBody = await send(key, { ...order, pallets: 13 });
        const otherOrder = await send(key, order, operator, 'A-2');

        for (const response of [otherBody, otherOrder]) {
            expect(response.status).toBe(422);
            expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
        }
        expect(executions).toBe(1);
    });

    it('runs one of ten concurrent duplicates; the others get 409 and Retry-After: 1', async () => {
        const key = randomUUID();
        hold = createGate();

        const original = send(key).then((response) => response);
        await waitFor(() => executions === 1);
        const inFlight = await storedRecord(operator, key);
        const pttl = await redis.pttl(`idem:${operator.claims.orgId}:${key}`);
        const duplicates = await Promise.all(Array.from({ length: 9 }, () => send(key)));
        hold.open();
        const settled = await original;
        const later = await send(key);

        expect(inFlight).toMatchObject({ state: 'IN_FLIGHT' });
        expect(pttl).toBeGreaterThan(0);
        expect(pttl).toBeLessThanOrEqual(60_000);
        for (const response of duplicates) {
            expect(response.status).toBe(409);
            expect(response.body.error.code).toBe('REQUEST_IN_PROGRESS');
            expect(response.headers['retry-after']).toBe('1');
        }
        expect(settled.status).toBe(201);
        expect(later.headers['idempotent-replayed']).toBe('true');
        expect(executions).toBe(1);
    });

    it('deletes the key after a 5xx so the retry runs again and succeeds', async () => {
        const key = randomUUID();
        nextOutcomes = ['crash', 'created'];

        const crashed = await send(key);
        const keyAfterCrash = await redis.exists(`idem:${operator.claims.orgId}:${key}`);
        const retry = await send(key);

        expect(crashed.status).toBe(500);
        expect(keyAfterCrash).toBe(0);
        expect(retry.status).toBe(201);
        expect(retry.headers['idempotent-replayed']).toBeUndefined();
        expect(executions).toBe(2);
    });

    it('stores a 4xx answer and replays it instead of running the request again', async () => {
        const key = randomUUID();
        nextOutcomes = ['conflict', 'created'];

        const first = await send(key);
        const retry = await send(key);

        expect(first.status).toBe(409);
        expect(retry.status).toBe(409);
        expect(retry.body.error.code).toBe('SLOT_UNAVAILABLE');
        expect(retry.headers['idempotent-replayed']).toBe('true');
        expect(executions).toBe(1);
    });

    it('scopes keys per organization and rejects a missing or short key', async () => {
        const key = randomUUID();
        const carrier = await callerFor(await createOrganization('CARRIER'), 'CARRIER_DISPATCHER');

        const fromOperator = await send(key);
        const fromCarrier = await send(key, order, carrier);
        const missing = await request(app)
            .post('/orders/A-1')
            .set('Authorization', operator.bearer)
            .send(order);
        const tooShort = await send('abc');

        expect(fromOperator.status).toBe(201);
        expect(fromCarrier.status).toBe(201);
        expect(fromCarrier.headers['idempotent-replayed']).toBeUndefined();
        expect(missing.status).toBe(400);
        expect(tooShort.status).toBe(400);
        expect(tooShort.body.error.code).toBe('VALIDATION_FAILED');
        expect(executions).toBe(2);
    });

    it('fails closed with 503 while Redis is down and never runs the handler', async () => {
        const key = randomUUID();

        const whileDown = await whileRedisDown(async () => await send(key));

        expect(whileDown.status).toBe(503);
        expect(whileDown.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
        expect(executions).toBe(0);
    });
});
