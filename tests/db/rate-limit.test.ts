import { setTimeout as sleep } from 'node:timers/promises';

import express, { type Express } from 'express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import type { UserRole } from '../../src/generated/prisma/enums.js';
import { errorHandler } from '../../src/http/error-handler.js';
import { requestId } from '../../src/http/request-id.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import {
    consumeSlidingWindow,
    SLIDING_WINDOW_LUA,
    type SlidingWindowResult,
} from '../../src/infra/redis/sliding-window-limiter.js';
import { rateLimitFacility } from '../../src/modules/billing/entitlements.middleware.js';
import { requireAuth } from '../../src/modules/identity/auth.middleware.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    callerFor,
    createOrganization,
    grantPro,
    whileRedisDown,
} from '../helpers/redis-fixtures.js';

const WINDOW_MS = 60_000;

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await closeRedis();
});

const scratchKey = (): string => `rl:test:${newId()}`;

const redisNowMs = async (): Promise<number> => {
    const [seconds, micros] = await redis.time();
    return Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
};

// An empty body: login answers 400 at once, so these calls measure only the limiter in front.
const loginFrom = (ip: string) => {
    return request(app).post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({});
};

// No cookie: refresh answers 401 at once, and logout 204.
const refreshFrom = (ip: string) => {
    return request(app).post('/api/v1/auth/refresh').set('X-Forwarded-For', ip);
};

const logoutFrom = (ip: string) => {
    return request(app).post('/api/v1/auth/logout').set('X-Forwarded-For', ip);
};

describe('slidingWindowLimit Lua script', () => {
    it('allows exactly `limit` calls per window and never records a refused one', async () => {
        const key = scratchKey();
        const results: SlidingWindowResult[] = [];

        for (let call = 0; call < 6; call += 1) {
            results.push(await consumeSlidingWindow(key, 5, WINDOW_MS));
        }

        const allowed = results.map((result) => result.allowed);

        expect(allowed).toEqual([true, true, true, true, true, false]);
        expect(results.map((result) => result.remaining)).toEqual([4, 3, 2, 1, 0, 0]);
        expect(results[5]?.retryAfterMs).toBeGreaterThan(0);
        expect(results[5]?.retryAfterMs).toBeLessThanOrEqual(WINDOW_MS);
        expect(await redis.zcard(key)).toBe(5);
        expect(await redis.pttl(key)).toBeGreaterThan(WINDOW_MS - 5_000);
    });

    it('counts 60 calls from 4 connections at once exactly: 20 allowed, 40 refused', async () => {
        const key = scratchKey();
        const connections = Array.from({ length: 4 }, () => redis.duplicate());

        // Each connection stands in for one API process with its own socket to Redis.
        for (const connection of connections) {
            const script = { numberOfKeys: 1, lua: SLIDING_WINDOW_LUA };
            connection.defineCommand('slidingWindowLimit', script);
            await connection.connect();
        }

        try {
            const burst = connections.flatMap((connection: Redis) => {
                return Array.from({ length: 15 }, () => {
                    return connection.slidingWindowLimit(key, WINDOW_MS, 20, newId());
                });
            });
            const replies = await Promise.all(burst);
            const allowed = replies.filter(([isAllowed]) => isAllowed === 1);

            expect(allowed).toHaveLength(20);
            expect(await redis.zcard(key)).toBe(20);
        } finally {
            await Promise.all(connections.map((connection) => connection.quit()));
        }
    });

    it('trims the window edge inclusively; Retry-After comes from the oldest entry', async () => {
        const key = scratchKey();
        const now = await redisNowMs();
        // One entry exactly one window old (trimmed), one that leaves the window in ~300 ms.
        await redis.zadd(key, now - WINDOW_MS, 'at-edge', now - WINDOW_MS + 300, 'recent');

        const blocked = await consumeSlidingWindow(key, 1, WINDOW_MS);
        const members = await redis.zrange(key, 0, -1);
        await sleep(blocked.retryAfterMs + 25);
        const afterWait = await consumeSlidingWindow(key, 1, WINDOW_MS);

        expect(members).toEqual(['recent']);
        expect(blocked.allowed).toBe(false);
        expect(blocked.retryAfterMs).toBeGreaterThanOrEqual(1);
        expect(blocked.retryAfterMs).toBeLessThanOrEqual(300);
        expect(afterWait.allowed).toBe(true);
    });

    it('answers a zero limit with a full-window retry (the #oldest guard)', async () => {
        const result = await consumeSlidingWindow(scratchKey(), 0, WINDOW_MS);

        expect(result).toEqual({ allowed: false, remaining: 0, retryAfterMs: WINDOW_MS });
    });
});

describe('rate limits on HTTP routes', () => {
    it('lets 20 sign-in requests per minute through from one IP; the rest get 429', async () => {
        const ip = '203.0.113.10';

        const burst = await Promise.all(Array.from({ length: 25 }, () => loginFrom(ip)));
        const passed = burst.filter((response) => response.status === 400);
        const limited = burst.filter((response) => response.status === 429);
        const otherClient = await loginFrom('203.0.113.11');
        const remaining = passed.map((response) => {
            return Number(response.headers['ratelimit-remaining']);
        });

        expect(passed).toHaveLength(20);
        expect(limited).toHaveLength(5);
        expect(remaining.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i));
        for (const response of limited) {
            expect(response.body.error.code).toBe('RATE_LIMITED');
            expect(response.headers['ratelimit-limit']).toBe('20');
            expect(Number(response.headers['retry-after'])).toBeGreaterThanOrEqual(1);
            expect(Number(response.headers['retry-after'])).toBeLessThanOrEqual(60);
        }
        expect(await redis.zcard(`rl:ip:${ip}`)).toBe(20);
        expect(otherClient.status).toBe(400);
    });

    it('gives refresh and logout their own 120 a minute, apart from sign-in', async () => {
        const ip = '203.0.113.13';

        const attempts = await Promise.all(Array.from({ length: 20 }, () => loginFrom(ip)));
        const loginBlocked = await loginFrom(ip);
        const reloads = await Promise.all(Array.from({ length: 119 }, () => refreshFrom(ip)));
        const signOut = await logoutFrom(ip);
        const overBudget = await refreshFrom(ip);

        expect(attempts.every((response) => response.status === 400)).toBe(true);
        expect(loginBlocked.status).toBe(429);
        expect(reloads.every((response) => response.status === 401)).toBe(true);
        expect(signOut.status).toBe(204);
        expect(overBudget.status).toBe(429);
        expect(overBudget.headers['ratelimit-limit']).toBe('120');
        expect(await redis.zcard(`rl:ip:${ip}`)).toBe(20);
        expect(await redis.zcard(`rl:session:${ip}`)).toBe(120);
    });

    it('spends one budget for a whole IPv6 /64 and unwraps IPv4-mapped addresses', async () => {
        const sameNetwork = Array.from({ length: 21 }, (_, index) => {
            return loginFrom(`2001:db8:77:1::${(index + 1).toString(16)}`);
        });

        const burst = await Promise.all(sameNetwork);
        const limited = burst.filter((response) => response.status === 429);
        const otherNetwork = await loginFrom('2001:db8:77:2::1');
        const mapped = await loginFrom('::ffff:203.0.113.14');
        const plain = await loginFrom('203.0.113.14');

        expect(limited).toHaveLength(1);
        expect(await redis.zcard('rl:ip:2001:db8:77:1::/64')).toBe(20);
        expect(otherNetwork.status).toBe(400);
        expect(mapped.headers['ratelimit-remaining']).toBe('19');
        expect(plain.headers['ratelimit-remaining']).toBe('18');
    });

    it('limits organization members by plan and org-less users per user', async () => {
        const freeOrg = await createOrganization('OPERATOR');
        const proOrg = await createOrganization('OPERATOR');
        const carrierOrg = await createOrganization('CARRIER');
        await grantPro(proOrg);

        const limitFor = async (orgId: string | null, role: UserRole) => {
            const caller = await callerFor(orgId, role);
            const response = await request(app)
                .get('/api/v1/me')
                .set('Authorization', caller.bearer);

            return { caller, limit: response.headers['ratelimit-limit'] };
        };

        const free = await limitFor(freeOrg, 'OPERATOR_ADMIN');
        const pro = await limitFor(proOrg, 'GATE_CLERK');
        const carrier = await limitFor(carrierOrg, 'CARRIER_DISPATCHER');
        const admin = await limitFor(null, 'PLATFORM_ADMIN');

        const limits = [free.limit, pro.limit, carrier.limit, admin.limit];

        expect(limits).toEqual(['60', '600', '60', '60']);
        expect(await redis.zcard(`rl:${proOrg}`)).toBe(1);
        expect(await redis.zcard(`rl:user:${admin.caller.claims.userId}`)).toBe(1);
    });

    it('gives a carrier on a facility route a pair budget set by the operator plan', async () => {
        const operatorOrg = await createOrganization('OPERATOR');
        const carrierOrg = await createOrganization('CARRIER');
        await grantPro(operatorOrg);
        const dispatcher = await callerFor(carrierOrg, 'CARRIER_DISPATCHER');
        const clerk = await callerFor(operatorOrg, 'GATE_CLERK');

        const facilityApp = (owner: string): Express => {
            const scoped = express();
            scoped.use(requestId);
            const limiter = rateLimitFacility(async () => owner);
            scoped.get('/availability', requireAuth, limiter, (_req, res) => {
                res.sendStatus(204);
            });
            scoped.use(errorHandler);
            return scoped;
        };

        const asCarrier = await request(facilityApp(operatorOrg))
            .get('/availability')
            .set('Authorization', dispatcher.bearer);
        const asClerk = await request(facilityApp(operatorOrg))
            .get('/availability')
            .set('Authorization', clerk.bearer);
        const unknownOwner = await request(facilityApp(newId()))
            .get('/availability')
            .set('Authorization', dispatcher.bearer);

        expect(asCarrier.status).toBe(204);
        expect(asCarrier.headers['ratelimit-limit']).toBe('600');
        expect(await redis.zcard(`rl:${carrierOrg}:${operatorOrg}`)).toBe(1);
        expect(await redis.exists(`rl:${carrierOrg}`)).toBe(0);
        expect(asClerk.headers['ratelimit-limit']).toBe('600');
        expect(await redis.zcard(`rl:${operatorOrg}`)).toBe(1);
        expect(unknownOwner.status).toBe(404);
    });

    it('fails closed with 503 while Redis is down and recovers once it is back', async () => {
        const ip = '203.0.113.12';

        const whileDown = await whileRedisDown(async () => await loginFrom(ip));
        const afterRecovery = await loginFrom(ip);

        expect(whileDown.status).toBe(503);
        expect(whileDown.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
        expect(afterRecovery.status).toBe(400);
        expect(afterRecovery.headers['ratelimit-remaining']).toBe('19');
    });
});
