import { randomBytes } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { UserRole } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { queueSessionKey } from '../../src/modules/identity/queue-session.js';
import { signAccessToken } from '../../src/modules/identity/token.service.js';
import { createLogger } from '../../src/shared/logger.js';
import { memberOf } from '../helpers/booking-fixtures.js';
import { uniqueEmail } from '../helpers/db-fixtures.js';
import { callerFor, createOrganization } from '../helpers/redis-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

const SESSION_PATH = '/api/v1/admin/queue-session';

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await closeRedis();
});

interface PlatformAdmin {
    userId: string;
    bearer: string;
}

const createPlatformAdmin = async (): Promise<PlatformAdmin> => {
    const user = await prisma.user.create({
        data: {
            email: uniqueEmail(),
            displayName: 'Platform Admin',
            role: UserRole.PLATFORM_ADMIN,
            emailVerifiedAt: new Date(),
        },
    });
    const token = await signAccessToken({
        userId: user.id,
        role: UserRole.PLATFORM_ADMIN,
        orgId: null,
    });

    return { userId: user.id, bearer: `Bearer ${token}` };
};

/** The bb_session entry of a Set-Cookie header, attributes included. */
const sessionCookieOf = (setCookie: unknown): string => {
    if (Array.isArray(setCookie)) {
        for (const value of setCookie) {
            if (typeof value === 'string' && value.startsWith('bb_session=')) {
                return value;
            }
        }
    }

    throw new Error('No bb_session cookie was set');
};

const tokenOf = (cookie: string): string => {
    return cookie.slice('bb_session='.length, cookie.indexOf(';'));
};

const openSession = async (admin: PlatformAdmin): Promise<string> => {
    const response = await request(app).post(SESSION_PATH).set('Authorization', admin.bearer);
    return tokenOf(sessionCookieOf(response.headers['set-cookie']));
};

const getDashboard = (token: string) => {
    return request(app).get('/admin/queues').set('Cookie', `bb_session=${token}`);
};

describe('queue dashboard session', () => {
    it('gives a platform admin a 15-minute, path-scoped, httpOnly session', async () => {
        const admin = await createPlatformAdmin();

        const response = await request(app).post(SESSION_PATH).set('Authorization', admin.bearer);
        expect(response.status).toBe(204);

        const cookie = sessionCookieOf(response.headers['set-cookie']);
        expect(cookie).toMatch(/^bb_session=[A-Za-z0-9_-]{43};/);
        expect(cookie).toContain('Path=/admin/queues');
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Strict');

        // Only the hash is stored, and it maps to the admin for at most 15 minutes.
        const key = queueSessionKey(tokenOf(cookie));
        expect(await redis.get(key)).toBe(admin.userId);
        expect(await redis.ttl(key)).toBeGreaterThan(890);

        const page = await getDashboard(tokenOf(cookie));
        expect(page.status).toBe(200);
        expect(page.headers['content-type']).toContain('text/html');
    });

    it('refuses a session to every other role', async () => {
        const operatorId = await createOrganization('OPERATOR');
        const operatorAdmin = await memberOf(operatorId, UserRole.OPERATOR_ADMIN);
        const onboardingUser = await callerFor(null, null);

        const asOperator = await request(app)
            .post(SESSION_PATH)
            .set('Authorization', operatorAdmin.bearer);
        const asOnboarding = await request(app)
            .post(SESSION_PATH)
            .set('Authorization', onboardingUser.bearer);

        expect(asOperator.status).toBe(403);
        expect(asOnboarding.status).toBe(403);
        expect(asOperator.headers['set-cookie']).toBeUndefined();
    });

    it('rejects a well-formed session that was never issued or has expired', async () => {
        const forged = randomBytes(32).toString('base64url');

        const response = await getDashboard(forged);

        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('closes the dashboard as soon as the user stops being a platform admin', async () => {
        const admin = await createPlatformAdmin();
        const token = await openSession(admin);

        // Back to a role-less onboarding account: no organization, no role.
        await prisma.user.update({ where: { id: admin.userId }, data: { role: null } });

        const response = await getDashboard(token);
        expect(response.status).toBe(403);
    });
});
