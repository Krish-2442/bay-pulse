import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { errorHandler } from '../../src/http/error-handler.js';
import { requestId } from '../../src/http/request-id.js';
import { rateLimitByIp } from '../../src/infra/redis/rate-limit.middleware.js';
import {
    rateLimitCaller,
    requireFeature,
} from '../../src/modules/billing/entitlements.middleware.js';
import {
    buildEntitlements,
    type Entitlements,
} from '../../src/modules/billing/entitlements.service.js';
import type { AccessClaims } from '../../src/modules/identity/token.service.js';

// The Lua limiter itself is covered against real Redis in tests/db; here only the HTTP contract.
const consumeSlidingWindow = vi.hoisted(() => vi.fn());

vi.mock('../../src/infra/redis/sliding-window-limiter.js', () => ({ consumeSlidingWindow }));

const OPERATOR_ORG = '019ad4c2-6f2b-7c4e-8d3e-5a9f7b2c3d4e';
const USER_ID = '019ad4c2-7a3c-7d5f-9e4f-6b0a8c3d4e5f';

const operatorRow = { type: 'OPERATOR', status: 'ACTIVE' } as const;
const freeOperator = buildEntitlements({ ...operatorRow, proSecondsLeft: null });
const proOperator = buildEntitlements({ ...operatorRow, proSecondsLeft: 600 });

// Stands in for requireAuth, which would read these from the JWT and the ent: cache.
const signedIn = (auth: AccessClaims, entitlements?: Entitlements) => {
    return (_req: Request, res: Response, next: NextFunction): void => {
        res.locals.auth = auth;
        res.locals.entitlements = entitlements;
        next();
    };
};

const buildApp = (auth: AccessClaims, entitlements?: Entitlements): Express => {
    const app = express();
    const done = (_req: Request, res: Response): void => {
        res.sendStatus(204);
    };

    app.set('trust proxy', 1);
    app.use(requestId);
    app.post('/login', rateLimitByIp, done);
    app.get('/team', signedIn(auth, entitlements), rateLimitCaller, done);
    app.put(
        '/webhook-endpoint',
        signedIn(auth, entitlements),
        requireFeature('outboundWebhooks'),
        done,
    );
    app.use(errorHandler);

    return app;
};

const operatorAdmin: AccessClaims = {
    userId: USER_ID,
    role: 'OPERATOR_ADMIN',
    orgId: OPERATOR_ORG,
};
const platformAdmin: AccessClaims = { userId: USER_ID, role: 'PLATFORM_ADMIN', orgId: null };

beforeEach(() => {
    consumeSlidingWindow.mockReset();
});

describe('rate-limit middleware', () => {
    it('keys auth routes by client IP and reports the remaining budget', async () => {
        consumeSlidingWindow.mockResolvedValue({ allowed: true, remaining: 7, retryAfterMs: 0 });

        const response = await request(buildApp(operatorAdmin))
            .post('/login')
            .set('X-Forwarded-For', '203.0.113.7');

        expect(response.status).toBe(204);
        expect(consumeSlidingWindow).toHaveBeenCalledWith('rl:ip:203.0.113.7', 20, 60_000);
        expect(response.headers['ratelimit-limit']).toBe('20');
        expect(response.headers['ratelimit-remaining']).toBe('7');
    });

    it('answers 429 with Retry-After rounded up to whole seconds', async () => {
        const refused = { allowed: false, remaining: 0, retryAfterMs: 1_500 };
        consumeSlidingWindow.mockResolvedValue(refused);

        const response = await request(buildApp(operatorAdmin)).post('/login');

        expect(response.status).toBe(429);
        expect(response.body.error.code).toBe('RATE_LIMITED');
        expect(response.headers['retry-after']).toBe('2');
        expect(response.headers['ratelimit-remaining']).toBe('0');
    });

    it('fails closed with 503 when the counter cannot be reached', async () => {
        consumeSlidingWindow.mockRejectedValue(new Error('Connection is closed.'));

        const response = await request(buildApp(operatorAdmin)).post('/login');

        expect(response.status).toBe(503);
        expect(response.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
    });

    it('takes the org limit from its plan; org-less callers get a per-user key', async () => {
        consumeSlidingWindow.mockResolvedValue({ allowed: true, remaining: 1, retryAfterMs: 0 });

        await request(buildApp(operatorAdmin, proOperator)).get('/team');
        await request(buildApp(operatorAdmin, freeOperator)).get('/team');
        await request(buildApp(platformAdmin)).get('/team');

        expect(consumeSlidingWindow.mock.calls).toEqual([
            [`rl:${OPERATOR_ORG}`, 600, 60_000],
            [`rl:${OPERATOR_ORG}`, 60, 60_000],
            [`rl:user:${USER_ID}`, 60, 60_000],
        ]);
    });
});

describe('requireFeature', () => {
    it('answers 402 PRO_PLAN_REQUIRED on Free and lets Pro through', async () => {
        const freeApp = buildApp(operatorAdmin, freeOperator);
        const proApp = buildApp(operatorAdmin, proOperator);

        const onFree = await request(freeApp).put('/webhook-endpoint');
        const onPro = await request(proApp).put('/webhook-endpoint');

        expect(onFree.status).toBe(402);
        expect(onFree.body.error).toMatchObject({
            code: 'PRO_PLAN_REQUIRED',
            details: { feature: 'outboundWebhooks' },
        });
        expect(onPro.status).toBe(204);
    });

    it('refuses callers without an organization with 403', async () => {
        const response = await request(buildApp(platformAdmin)).put('/webhook-endpoint');

        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('FORBIDDEN');
    });
});
