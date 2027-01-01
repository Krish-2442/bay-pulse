import { inspect } from 'node:util';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import type { MailMessage } from '../../src/infra/mail/mailer.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { sha256Hex } from '../../src/modules/identity/token.service.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import { hashPassword } from '../../src/shared/password.js';
import { ownerPool, uniqueEmail } from '../helpers/db-fixtures.js';

const outbox = vi.hoisted((): MailMessage[] => []);

// An in-memory outbox replaces the log transport so tests can follow the emailed link.
vi.mock('../../src/infra/mail/mailer.js', () => ({
    sendMail: async (message: MailMessage): Promise<void> => {
        outbox.push(message);
    },
}));

// Keep the service's logger accessible so the cleanup tests can inspect its warning arguments.
vi.mock(import('../../src/shared/logger.js'), async (importOriginal) => {
    const { createLogger } = await importOriginal();
    const authLogger = createLogger('auth');
    return {
        createLogger: (name, options) =>
            name === 'auth' ? authLogger : createLogger(name, options),
    };
});

interface Member {
    userId: string;
    orgId: string;
    email: string;
}

interface SignedIn {
    accessToken: string;
    refreshToken: string;
}

const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'a completely different passphrase';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

let memberPasswordHash = '';

beforeAll(async () => {
    await redis.connect();
    memberPasswordHash = await hashPassword(PASSWORD);
});

afterAll(async () => {
    await closeRedis();
});

const createMember = async (): Promise<Member> => {
    const organization = await prisma.organization.create({
        data: { type: 'OPERATOR', name: 'Sahyadri Agro Foods' },
    });
    const email = uniqueEmail();

    const user = await prisma.user.create({
        data: {
            email,
            passwordHash: memberPasswordHash,
            displayName: 'Ananya Kulkarni',
            role: 'OPERATOR_ADMIN',
            organizationId: organization.id,
            emailVerifiedAt: new Date(),
        },
    });

    return { userId: user.id, orgId: organization.id, email };
};

const setOrgStatus = async (orgId: string, status: 'ACTIVE' | 'SUSPENDED'): Promise<void> => {
    await prisma.organization.update({ where: { id: orgId }, data: { status } });
};

const register = (email: string, password = PASSWORD) => {
    const body = { email, password, displayName: 'Ananya Kulkarni' };
    return request(app).post('/api/v1/auth/register').send(body);
};

const verify = (token: string, password = PASSWORD) => {
    return request(app).post('/api/v1/auth/verify-email').send({ token, password });
};

const login = (email: string, password = PASSWORD) => {
    return request(app).post('/api/v1/auth/login').send({ email, password });
};

const refreshWith = (refreshToken: string) => {
    return request(app).post('/api/v1/auth/refresh').set('Cookie', `rt=${refreshToken}`);
};

const latestLinkTokenFor = (email: string): string => {
    const message = outbox.findLast((mail) => mail.to === email);
    const isVerification = message?.template === 'verify-email';
    const token = isVerification ? new URL(message.data.verifyUrl).searchParams.get('token') : null;

    if (token === null) {
        throw new Error(`No verification link was sent to ${email}`);
    }

    return token;
};

const refreshCookieOf = (headers: Record<string, unknown>): string => {
    const setCookie = headers['set-cookie'];
    const cookies = Array.isArray(setCookie) ? setCookie.map(String) : [];
    const cookie = cookies.find((value) => value.startsWith('rt='));

    if (cookie === undefined) {
        throw new Error('The response did not set the rt cookie');
    }

    return cookie;
};

const tokenOf = (cookie: string): string => cookie.slice('rt='.length, cookie.indexOf(';'));

const signIn = async (email: string, password = PASSWORD): Promise<SignedIn> => {
    const response = await login(email, password);

    expect(response.status).toBe(200);

    return {
        accessToken: response.body.data.accessToken,
        refreshToken: tokenOf(refreshCookieOf(response.headers)),
    };
};

const familyRowsOf = async (refreshToken: string) => {
    const presented = await prisma.refreshToken.findUniqueOrThrow({
        where: { tokenHash: sha256Hex(refreshToken) },
    });

    return prisma.refreshToken.findMany({
        where: { familyId: presented.familyId },
        orderBy: { id: 'asc' },
    });
};

describe('registration and email verification', () => {
    it('answers new and verified emails alike and never touches a verified account', async () => {
        const member = await createMember();
        const email = uniqueEmail();
        const sentBefore = outbox.length;

        const fresh = await register(email);
        const taken = await register(member.email, NEW_PASSWORD);

        expect(fresh.status).toBe(202);
        expect(taken.status).toBe(202);
        expect(taken.body).toEqual({ success: true, data: { email: member.email } });
        expect(outbox).toHaveLength(sentBefore + 1);

        const pending = await prisma.user.findUniqueOrThrow({ where: { email } });
        const existing = await prisma.user.findUniqueOrThrow({ where: { email: member.email } });

        expect(pending.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
        expect(pending.emailVerifiedAt).toBeNull();
        expect(existing.passwordHash).toBe(memberPasswordHash);
    });

    it('keeps only the token hash for 24 hours and accepts each link once', async () => {
        const email = uniqueEmail();
        await register(email);
        const token = latestLinkTokenFor(email);
        const key = `verify:${sha256Hex(token)}`;

        const ttl = await redis.ttl(key);
        const beforeVerification = await login(email);
        const firstUse = await verify(token);
        const replay = await verify(token);

        expect(ttl).toBeGreaterThan(86_000);
        expect(ttl).toBeLessThanOrEqual(86_400);
        expect(beforeVerification.status).toBe(403);
        expect(beforeVerification.body.error.details).toEqual({ reason: 'EMAIL_NOT_VERIFIED' });
        expect(firstUse.status).toBe(204);
        expect(replay.status).toBe(400);
        expect(replay.body.error.code).toBe('VALIDATION_FAILED');
        expect(await redis.exists(key)).toBe(0);

        await signIn(email);
    });

    it('keeps the link after a typo, then consumes it on successful verification', async () => {
        const email = uniqueEmail();
        await register(email);
        const token = latestLinkTokenFor(email);
        const key = `verify:${sha256Hex(token)}`;
        const stored = await redis.get(key);
        const expiresAt = await redis.pexpiretime(key);

        const wrong = await verify(token, 'typo');
        expect(wrong.status).toBe(401);
        expect(wrong.body.error.code).toBe('UNAUTHENTICATED');
        expect(wrong.headers['ratelimit-limit']).toBe('20');
        expect(await redis.get(key)).toBe(stored);
        expect(await redis.pexpiretime(key)).toBe(expiresAt);
        expect((await login(email)).status).toBe(403);

        expect((await verify(token)).status).toBe(204);
        expect(await redis.exists(key)).toBe(0);
        expect((await verify(token)).status).toBe(400);
        await signIn(email);
    });

    it('keeps the committed 204 and rejects a replay even when Redis deletion fails', async () => {
        const email = uniqueEmail();
        await register(email);
        const token = latestLinkTokenFor(email);
        const key = `verify:${sha256Hex(token)}`;
        const warn = vi.spyOn(createLogger('auth'), 'warn');
        const remove = vi.spyOn(redis, 'del').mockRejectedValue(new Error(`Failed for ${token}`));

        try {
            expect((await verify(token)).status).toBe(204);
            const user = await prisma.user.findUniqueOrThrow({ where: { email } });
            expect(user.emailVerifiedAt).toBeInstanceOf(Date);
            expect(await redis.exists(key)).toBe(1);
            expect(warn).toHaveBeenCalledOnce();

            const replay = await verify(token);
            expect(replay.status).toBe(400);
            expect(replay.body.error.code).toBe('VALIDATION_FAILED');
            expect(remove.mock.calls).toEqual([[key], [key]]);
            expect(warn).toHaveBeenCalledTimes(2);
            expect(inspect(warn.mock.calls)).not.toContain(token);
        } finally {
            remove.mockRestore();
            warn.mockRestore();
            await redis.del(key);
        }
    });

    it('retires submitted links for missing users and accounts without a password', async () => {
        const email = uniqueEmail();
        await register(email);
        const token = latestLinkTokenFor(email);
        const key = `verify:${sha256Hex(token)}`;
        const user = await prisma.user.update({ where: { email }, data: { passwordHash: null } });
        expect(user.emailVerifiedAt).toBeNull();
        expect((await verify(token)).status).toBe(400);
        expect(await redis.exists(key)).toBe(0);

        const missing = { userId: newId(), credential: sha256Hex(memberPasswordHash) };
        await redis.set(key, JSON.stringify(missing), 'EX', 60);
        expect((await verify(token)).status).toBe(400);
        expect(await redis.exists(key)).toBe(0);
    });

    it('allows only one verification when two submissions overlap', async () => {
        const email = uniqueEmail();
        await register(email);
        const token = latestLinkTokenFor(email);

        const results = await Promise.all([verify(token), verify(token)]);
        expect(results.map((response) => response.status).sort()).toEqual([204, 400]);
        expect(await redis.exists(`verify:${sha256Hex(token)}`)).toBe(0);
    });

    it('rejects a password replacement committed between the credential check and activation', async () => {
        const email = uniqueEmail();
        await register(email);
        const token = latestLinkTokenFor(email);
        const replacement = await hashPassword(NEW_PASSWORD);
        const holder = await ownerPool.connect();
        let verification: Promise<request.Response>;

        try {
            await holder.query('BEGIN');
            await holder.query('UPDATE users SET password_hash = $1 WHERE email = $2', [
                replacement,
                email,
            ]);

            // The old hash is still visible until we commit. Wait for the actual activation write.
            verification = Promise.resolve(verify(token));
            await vi.waitFor(
                async () => {
                    const result = await holder.query(
                        'SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
                    );
                    expect(result.rowCount).toBeGreaterThan(0);
                },
                { timeout: 2000, interval: 20 },
            );
            await holder.query('COMMIT');
        } catch (error) {
            await holder.query('ROLLBACK');
            throw error;
        } finally {
            holder.release();
        }

        expect((await verification).status).toBe(400);
        expect(await redis.exists(`verify:${sha256Hex(token)}`)).toBe(0);
        const user = await prisma.user.findUniqueOrThrow({ where: { email } });
        expect(user.passwordHash).toBe(replacement);
        expect(user.emailVerifiedAt).toBeNull();
        expect((await login(email, NEW_PASSWORD)).status).toBe(403);
    });

    it('retires older links when a pending account registers again', async () => {
        const email = uniqueEmail();
        await register(email, PASSWORD);
        const firstLink = latestLinkTokenFor(email);
        await register(email, NEW_PASSWORD);
        const secondLink = latestLinkTokenFor(email);

        expect((await verify(firstLink)).status).toBe(400);
        expect(await redis.exists(`verify:${sha256Hex(firstLink)}`)).toBe(0);
        expect(await redis.exists(`verify:${sha256Hex(secondLink)}`)).toBe(1);
        expect((await verify(secondLink, NEW_PASSWORD)).status).toBe(204);
        expect((await login(email, PASSWORD)).status).toBe(401);

        await signIn(email, NEW_PASSWORD);
    });
});

describe('login', () => {
    it('returns a session plus an httpOnly, SameSite=Strict cookie for the auth routes', async () => {
        const member = await createMember();

        const response = await login(member.email);
        const cookie = refreshCookieOf(response.headers);
        const [row] = await familyRowsOf(tokenOf(cookie));

        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.body.data).toMatchObject({
            tokenType: 'Bearer',
            expiresIn: 900,
            user: { id: member.userId, role: 'OPERATOR_ADMIN', emailVerified: true },
        });
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Strict');
        expect(cookie).toContain('Path=/api/v1/auth');
        expect(row).toMatchObject({ userId: member.userId, revokedAt: null, replacedById: null });
        expect(row?.familyId).toBe(row?.id);
    });

    it('answers a wrong password and an unknown email with the same 401', async () => {
        const member = await createMember();

        const wrongPassword = await login(member.email, NEW_PASSWORD);
        const unknownEmail = await login(uniqueEmail());

        expect(wrongPassword.status).toBe(401);
        expect(unknownEmail.status).toBe(401);
        expect(unknownEmail.body.error.message).toBe(wrongPassword.body.error.message);
    });

    it('refuses members of a suspended organization', async () => {
        const member = await createMember();
        await setOrgStatus(member.orgId, 'SUSPENDED');

        const response = await login(member.email);

        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('ORG_SUSPENDED');
    });
});

describe('refresh token rotation', () => {
    it('replaces the presented token with a new one in the same family', async () => {
        const member = await createMember();
        const { refreshToken } = await signIn(member.email);

        const response = await refreshWith(refreshToken);
        const next = tokenOf(refreshCookieOf(response.headers));
        const [first, second] = await familyRowsOf(next);

        expect(response.status).toBe(200);
        expect(next).not.toBe(refreshToken);
        expect(first?.tokenHash).toBe(sha256Hex(refreshToken));
        expect(first?.revokedAt).not.toBeNull();
        expect(first?.replacedById).toBe(second?.id);
        expect(second).toMatchObject({ tokenHash: sha256Hex(next), revokedAt: null });
    });

    it('revokes the whole family when a rotated token is replayed', async () => {
        const member = await createMember();
        const { refreshToken: stolen } = await signIn(member.email);
        const rotated = await refreshWith(stolen);
        const current = tokenOf(refreshCookieOf(rotated.headers));

        const replay = await refreshWith(stolen);
        const family = await familyRowsOf(current);
        const legitimateClient = await refreshWith(current);

        expect(replay.status).toBe(401);
        expect(replay.body.error.code).toBe('REFRESH_TOKEN_REUSED');
        expect(refreshCookieOf(replay.headers)).toContain('Expires=Thu, 01 Jan 1970');
        expect(family.every((row) => row.revokedAt !== null)).toBe(true);
        expect(legitimateClient.status).toBe(401);
        expect(legitimateClient.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('lets exactly one of ten concurrent refreshes with the same token win', async () => {
        const member = await createMember();
        const { refreshToken } = await signIn(member.email);

        const racers = Array.from({ length: 10 }, () => refreshWith(refreshToken));
        const responses = await Promise.all(racers);
        const outcomes = responses.map((res) => (res.status === 200 ? 'OK' : res.body.error.code));
        const family = await familyRowsOf(refreshToken);

        expect(outcomes.filter((outcome) => outcome === 'OK')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome === 'REFRESH_TOKEN_REUSED')).toHaveLength(9);
        expect(family).toHaveLength(2);
        expect(family.filter((row) => row.revokedAt === null)).toHaveLength(0);
    });

    it('refuses a suspended organization and revokes the family', async () => {
        const member = await createMember();
        const { refreshToken } = await signIn(member.email);
        await setOrgStatus(member.orgId, 'SUSPENDED');

        const response = await refreshWith(refreshToken);
        const family = await familyRowsOf(refreshToken);

        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('ORG_SUSPENDED');
        expect(family.every((row) => row.revokedAt !== null)).toBe(true);
    });

    it('logout revokes the family and clears the cookie', async () => {
        const member = await createMember();
        const { refreshToken } = await signIn(member.email);

        const response = await request(app)
            .post('/api/v1/auth/logout')
            .set('Cookie', `rt=${refreshToken}`);
        const afterLogout = await refreshWith(refreshToken);

        expect(response.status).toBe(204);
        expect(refreshCookieOf(response.headers)).toContain('Expires=Thu, 01 Jan 1970');
        expect(afterLogout.status).toBe(401);
        expect(afterLogout.body.error.code).toBe('UNAUTHENTICATED');
    });
});

describe('requireAuth on GET /me', () => {
    it('returns the caller for a valid bearer token and 401 without one', async () => {
        const member = await createMember();
        const { accessToken } = await signIn(member.email);

        const signedIn = await request(app)
            .get('/api/v1/me')
            .set('Authorization', `Bearer ${accessToken}`);
        const anonymous = await request(app).get('/api/v1/me');

        expect(signedIn.status).toBe(200);
        expect(signedIn.body.data).toMatchObject({
            id: member.userId,
            email: member.email,
            organization: { id: member.orgId, status: 'ACTIVE' },
        });
        expect(anonymous.status).toBe(401);
    });

    it('applies suspension on the next request, reading ent: before PostgreSQL', async () => {
        const member = await createMember();
        const { accessToken } = await signIn(member.email);
        const cacheKey = `ent:${member.orgId}`;
        const limits = { requestsPerMinute: 60, bookingHorizonDays: 7 };
        const suspendedEntry = { type: 'OPERATOR', status: 'SUSPENDED', plan: 'FREE', limits };

        const getMe = () => {
            return request(app).get('/api/v1/me').set('Authorization', `Bearer ${accessToken}`);
        };

        await redis.set(cacheKey, JSON.stringify(suspendedEntry), 'EX', 300);
        const cachedSuspension = await getMe();
        await redis.del(cacheKey);
        const afterInvalidation = await getMe();
        const repopulated = await redis.get(cacheKey);
        await setOrgStatus(member.orgId, 'SUSPENDED');
        // Cache-aside: a committed change shows once ent: is dropped, as the admin route does.
        await redis.del(cacheKey);
        const databaseSuspension = await getMe();

        expect(cachedSuspension.status).toBe(403);
        expect(cachedSuspension.body.error.code).toBe('ORG_SUSPENDED');
        expect(afterInvalidation.status).toBe(200);
        expect(JSON.parse(repopulated ?? 'null')).toMatchObject({ status: 'ACTIVE', plan: 'FREE' });
        expect(databaseSuspension.status).toBe(403);
    });
});
