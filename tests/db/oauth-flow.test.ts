import { createHash, randomInt } from 'node:crypto';

import { exportJWK, generateKeyPair, SignJWT, type GenerateKeyPairResult, type JWK } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import type { MailMessage } from '../../src/infra/mail/mailer.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { createLogger } from '../../src/shared/logger.js';
import { hashPassword } from '../../src/shared/password.js';
import { uniqueEmail } from '../helpers/db-fixtures.js';

const outbox = vi.hoisted((): MailMessage[] => []);

vi.mock('../../src/infra/mail/mailer.js', () => ({
    sendMail: async (message: MailMessage): Promise<void> => {
        outbox.push(message);
    },
}));

type Provider = 'google' | 'github';

interface Attempt {
    flowSetCookie: string;
    cookie: string;
    state: string;
    nonce: string;
    codeChallenge: string;
}

interface GoogleIdentity {
    sub: string;
    email: string;
    emailVerified: boolean;
    nonce: string;
}

interface GitHubEmail {
    email: string;
    primary: boolean;
    verified: boolean;
}

interface GitHubIdentity {
    id: number;
    login: string;
    emails: GitHubEmail[];
}

interface Member {
    id: string;
    email: string;
}

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';
const GITHUB_EMAILS_URL = 'https://api.github.com/user/emails';
const KEY_ID = 'test-signing-key';
const PASSWORD = 'correct horse battery staple';
const ATTACKER_PASSWORD = 'attacker-chosen-password';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

// What the fake providers answer next; each test sets the identity it needs.
let googleIdentity: GoogleIdentity = { sub: '', email: '', emailVerified: true, nonce: '' };
let githubIdentity: GitHubIdentity = { id: 0, login: '', emails: [] };
const tokenRequests: URLSearchParams[] = [];

let signingKey: GenerateKeyPairResult['privateKey'];
let publicJwk: JWK;
let memberPasswordHash = '';

const jsonResponse = (body: unknown): Response => {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
};

const signGoogleIdToken = async (identity: GoogleIdentity): Promise<string> => {
    const claims = {
        email: identity.email,
        email_verified: identity.emailVerified,
        nonce: identity.nonce,
        name: 'Meera Joshi',
    };

    return new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: KEY_ID, typ: 'JWT' })
        .setSubject(identity.sub)
        .setIssuer('https://accounts.google.com')
        .setAudience(process.env.GOOGLE_CLIENT_ID ?? '')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(signingKey);
};

// Stands in for Google and GitHub; any other outbound request fails the test.
const fakeProviders = async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);

    switch (url) {
        case GOOGLE_JWKS_URL:
            return jsonResponse({ keys: [publicJwk] });
        case GOOGLE_TOKEN_URL:
            tokenRequests.push(new URLSearchParams(String(init?.body)));
            return jsonResponse({ id_token: await signGoogleIdToken(googleIdentity) });
        case GITHUB_TOKEN_URL:
            tokenRequests.push(new URLSearchParams(String(init?.body)));
            return jsonResponse({ access_token: 'gho_test', token_type: 'bearer' });
        case GITHUB_USER_URL:
            return jsonResponse({ id: githubIdentity.id, login: githubIdentity.login, name: null });
        case GITHUB_EMAILS_URL:
            return jsonResponse(githubIdentity.emails);
        default:
            throw new Error(`Unexpected outbound request to ${url}`);
    }
};

beforeAll(async () => {
    const keyPair = await generateKeyPair('RS256');
    signingKey = keyPair.privateKey;
    publicJwk = { ...(await exportJWK(keyPair.publicKey)), kid: KEY_ID, alg: 'RS256', use: 'sig' };
    memberPasswordHash = await hashPassword(PASSWORD);

    vi.stubGlobal('fetch', fakeProviders);
    await redis.connect();
});

afterAll(async () => {
    vi.unstubAllGlobals();
    await closeRedis();
});

const numericId = (): number => randomInt(1, 2 ** 47);

const challengeOf = (codeVerifier: string): string => {
    return createHash('sha256').update(codeVerifier).digest('base64url');
};

const setCookieNamed = (headers: Record<string, unknown>, name: string): string | undefined => {
    const setCookie = headers['set-cookie'];
    const cookies = Array.isArray(setCookie) ? setCookie.map(String) : [];

    return cookies.find((cookie) => cookie.startsWith(`${name}=`));
};

const namePairOf = (setCookie: string): string => setCookie.slice(0, setCookie.indexOf(';'));

const startAttempt = async (provider: Provider): Promise<Attempt> => {
    const response = await request(app).get(`/api/v1/auth/oauth/${provider}/start`);
    const location = new URL(String(response.headers.location));
    const flowSetCookie = setCookieNamed(response.headers, 'oauth_flow');
    const state = location.searchParams.get('state');

    if (response.status !== 302 || flowSetCookie === undefined || state === null) {
        throw new Error(`OAuth start for ${provider} did not redirect with a flow cookie`);
    }

    return {
        flowSetCookie,
        cookie: namePairOf(flowSetCookie),
        state,
        nonce: location.searchParams.get('nonce') ?? '',
        codeChallenge: location.searchParams.get('code_challenge') ?? '',
    };
};

const finishAttempt = (provider: Provider, attempt: Attempt, state = attempt.state) => {
    return request(app)
        .get(`/api/v1/auth/oauth/${provider}/callback`)
        .query({ state, code: 'provider-issued-code' })
        .set('Cookie', attempt.cookie);
};

const login = (email: string, password = PASSWORD) => {
    return request(app).post('/api/v1/auth/login').send({ email, password });
};

const createMember = async (status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE'): Promise<Member> => {
    const organization = await prisma.organization.create({
        data: { type: 'OPERATOR', name: 'Sahyadri Agro Foods', status },
    });

    return prisma.user.create({
        data: {
            email: uniqueEmail(),
            passwordHash: memberPasswordHash,
            displayName: 'Ananya Kulkarni',
            role: 'OPERATOR_ADMIN',
            organizationId: organization.id,
            emailVerifiedAt: new Date(),
        },
        select: { id: true, email: true },
    });
};

const latestVerifyTokenFor = (email: string): string => {
    const message = outbox.findLast((mail) => mail.to === email);
    const isVerification = message?.template === 'verify-email';
    const token = isVerification ? new URL(message.data.verifyUrl).searchParams.get('token') : null;

    if (token === null) {
        throw new Error(`No verification link was sent to ${email}`);
    }

    return token;
};

describe('Google sign-in', () => {
    it('creates a verified password-less account; only a cookie reaches the app', async () => {
        const email = uniqueEmail();
        const attempt = await startAttempt('google');
        googleIdentity = {
            sub: String(numericId()),
            email,
            emailVerified: true,
            nonce: attempt.nonce,
        };

        const callback = await finishAttempt('google', attempt);
        const refreshSetCookie = setCookieNamed(callback.headers, 'rt') ?? '';
        const clearedFlowCookie = setCookieNamed(callback.headers, 'oauth_flow');
        const exchange = tokenRequests.at(-1);
        const user = await prisma.user.findUniqueOrThrow({
            where: { email },
            include: { oauthAccounts: true },
        });
        const session = await request(app)
            .post('/api/v1/auth/refresh')
            .set('Cookie', namePairOf(refreshSetCookie));

        expect(attempt.flowSetCookie).toContain('HttpOnly');
        expect(attempt.flowSetCookie).toContain('SameSite=Lax');
        expect(attempt.flowSetCookie).toContain('Path=/api/v1/auth/oauth/google');
        expect(callback.status).toBe(302);
        expect(callback.headers.location).toBe(process.env.APP_ORIGIN);
        expect(refreshSetCookie).toContain('HttpOnly');
        expect(refreshSetCookie).toContain('SameSite=Strict');
        expect(clearedFlowCookie).toContain('Expires=Thu, 01 Jan 1970');
        expect(challengeOf(exchange?.get('code_verifier') ?? '')).toBe(attempt.codeChallenge);
        expect(exchange?.get('redirect_uri')).toBe(
            'http://localhost:4000/api/v1/auth/oauth/google/callback',
        );
        expect(user).toMatchObject({ passwordHash: null, role: null, displayName: 'Meera Joshi' });
        expect(user.emailVerifiedAt).not.toBeNull();
        expect(user.oauthAccounts).toEqual([
            expect.objectContaining({ provider: 'GOOGLE', providerUserId: googleIdentity.sub }),
        ]);
        expect(session.status).toBe(200);
        expect(session.body.data.user).toMatchObject({ email, role: null, emailVerified: true });
    });

    it('refuses a state that does not match the cookie and never contacts Google', async () => {
        const attempt = await startAttempt('google');
        const exchangesBefore = tokenRequests.length;

        const forged = await finishAttempt('google', attempt, 'attacker-chosen-state');

        expect(forged.status).toBe(400);
        expect(forged.body.error.details.issues[0].code).toBe('state_mismatch');
        expect(setCookieNamed(forged.headers, 'oauth_flow')).toContain('Expires=Thu, 01 Jan 1970');
        expect(setCookieNamed(forged.headers, 'rt')).toBeUndefined();
        expect(tokenRequests).toHaveLength(exchangesBefore);
    });

    it('returns to the sign-in page when the user presses Cancel at the provider', async () => {
        const attempt = await startAttempt('google');
        const exchangesBefore = tokenRequests.length;

        const cancelled = await request(app)
            .get('/api/v1/auth/oauth/google/callback')
            .query({ state: attempt.state, error: 'access_denied' })
            .set('Cookie', attempt.cookie);

        expect(cancelled.status).toBe(302);
        expect(cancelled.headers.location).toBe(`${process.env.APP_ORIGIN}/login`);
        expect(setCookieNamed(cancelled.headers, 'oauth_flow')).toContain(
            'Expires=Thu, 01 Jan 1970',
        );
        expect(setCookieNamed(cancelled.headers, 'rt')).toBeUndefined();
        expect(tokenRequests).toHaveLength(exchangesBefore);
    });

    it('rejects a replayed ID token and an unverified email, creating no account', async () => {
        const email = uniqueEmail();
        const sub = String(numericId());

        const replayed = await startAttempt('google');
        googleIdentity = { sub, email, emailVerified: true, nonce: 'nonce-of-an-older-login' };
        const replay = await finishAttempt('google', replayed);

        const unverified = await startAttempt('google');
        googleIdentity = { sub, email, emailVerified: false, nonce: unverified.nonce };
        const unverifiedEmail = await finishAttempt('google', unverified);

        expect(replay.status).toBe(401);
        expect(replay.body.error.code).toBe('UNAUTHENTICATED');
        expect(unverifiedEmail.status).toBe(403);
        expect(unverifiedEmail.body.error.details).toEqual({ reason: 'EMAIL_NOT_VERIFIED' });
        expect(await prisma.user.count({ where: { email } })).toBe(0);
    });
});

describe('GitHub sign-in', () => {
    it('links the verified primary email onto an existing password account once', async () => {
        const member = await createMember();
        githubIdentity = {
            id: numericId(),
            login: 'ananya-k',
            emails: [
                { email: uniqueEmail(), primary: false, verified: true },
                { email: member.email.toUpperCase(), primary: true, verified: true },
            ],
        };

        const first = await finishAttempt('github', await startAttempt('github'));
        const second = await finishAttempt('github', await startAttempt('github'));
        const links = await prisma.oAuthAccount.findMany({ where: { userId: member.id } });
        const githubUserId = String(githubIdentity.id);
        const passwordLogin = await login(member.email);

        expect(first.status).toBe(302);
        expect(second.status).toBe(302);
        expect(tokenRequests.at(-1)?.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(links).toEqual([
            expect.objectContaining({ provider: 'GITHUB', providerUserId: githubUserId }),
        ]);
        expect(passwordLogin.status).toBe(200);
    });

    it('wipes a pending registration before linking the real owner (pre-hijack)', async () => {
        const victimEmail = uniqueEmail();
        await request(app).post('/api/v1/auth/register').send({
            email: victimEmail,
            password: ATTACKER_PASSWORD,
            displayName: 'Not The Owner',
        });
        const pending = await prisma.user.findUniqueOrThrow({ where: { email: victimEmail } });
        const attackerLink = latestVerifyTokenFor(victimEmail);
        githubIdentity = {
            id: numericId(),
            login: 'real-owner',
            emails: [{ email: victimEmail, primary: true, verified: true }],
        };

        const ownerSignIn = await finishAttempt('github', await startAttempt('github'));
        const owner = await prisma.user.findUniqueOrThrow({
            where: { email: victimEmail },
            include: { oauthAccounts: true },
        });
        const attackerLogin = await login(victimEmail, ATTACKER_PASSWORD);
        const attackerVerify = await request(app)
            .post('/api/v1/auth/verify-email')
            .send({ token: attackerLink, password: ATTACKER_PASSWORD });

        expect(pending.passwordHash).not.toBeNull();
        expect(ownerSignIn.status).toBe(302);
        expect(owner.id).toBe(pending.id);
        expect(owner).toMatchObject({ passwordHash: null, displayName: 'real-owner' });
        expect(owner.emailVerifiedAt).not.toBeNull();
        expect(owner.oauthAccounts).toHaveLength(1);
        expect(attackerLogin.status).toBe(401);
        expect(attackerVerify.status).toBe(400);
    });

    it('refuses an unverified primary email and members of a suspended organization', async () => {
        githubIdentity = {
            id: numericId(),
            login: 'unverified-user',
            emails: [{ email: uniqueEmail(), primary: true, verified: false }],
        };
        const unverified = await finishAttempt('github', await startAttempt('github'));

        const member = await createMember('SUSPENDED');
        githubIdentity = {
            id: numericId(),
            login: 'suspended-user',
            emails: [{ email: member.email, primary: true, verified: true }],
        };
        const suspended = await finishAttempt('github', await startAttempt('github'));

        expect(unverified.status).toBe(403);
        expect(unverified.body.error.details).toEqual({ reason: 'EMAIL_NOT_VERIFIED' });
        expect(suspended.status).toBe(403);
        expect(suspended.body.error.code).toBe('ORG_SUSPENDED');
        expect(setCookieNamed(suspended.headers, 'rt')).toBeUndefined();
    });
});
