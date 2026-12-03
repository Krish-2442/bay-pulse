import { decodeJwt, decodeProtectedHeader, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    ACCESS_TOKEN_TTL_SECONDS,
    newOpaqueToken,
    REFRESH_COOKIE_OPTIONS,
    sha256Hex,
    signAccessToken,
    verifyAccessToken,
    type AccessClaims,
} from '../../src/modules/identity/token.service.js';

const operatorAdmin: AccessClaims = {
    userId: '019ad4c2-5e1a-7b3f-9c2d-4f8e6a1b2c3d',
    role: 'OPERATOR_ADMIN',
    orgId: '019ad4c2-6f2b-7c4e-8d3e-5a9f7b2c3d4e',
};

const unauthenticated = { code: 'UNAUTHENTICATED', statusCode: 401 };

const toBase64Url = (value: object): string => {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
};

afterEach(() => {
    vi.useRealTimers();
});

describe('access tokens', () => {
    it('round-trips the claims in an HS256 JWT with a kid and a 15-minute lifetime', async () => {
        const token = await signAccessToken(operatorAdmin);

        const header = decodeProtectedHeader(token);
        const payload = decodeJwt(token);

        expect(header).toMatchObject({ alg: 'HS256', typ: 'JWT' });
        expect(header.kid).toMatch(/^[0-9a-f]{16}$/);
        expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(ACCESS_TOKEN_TTL_SECONDS);
        await expect(verifyAccessToken(token)).resolves.toEqual(operatorAdmin);
    });

    it('keeps null role and organization for a user who is still onboarding', async () => {
        const onboarding: AccessClaims = {
            userId: operatorAdmin.userId,
            role: null,
            orgId: null,
        };

        const token = await signAccessToken(onboarding);

        await expect(verifyAccessToken(token)).resolves.toEqual(onboarding);
    });

    it('rejects a token whose payload was edited after signing', async () => {
        const [header, payload, signature] = (await signAccessToken(operatorAdmin)).split('.');
        const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString());
        const escalated = toBase64Url({ ...claims, role: 'PLATFORM_ADMIN', org: null });

        const forged = `${header}.${escalated}.${signature}`;

        await expect(verifyAccessToken(forged)).rejects.toMatchObject(unauthenticated);
    });

    it('rejects an unsigned alg=none token even when it copies a valid kid', async () => {
        const valid = await signAccessToken(operatorAdmin);
        const { kid } = decodeProtectedHeader(valid);
        const payload = decodeJwt(valid);

        const header = toBase64Url({ alg: 'none', typ: 'JWT', kid });
        const unsigned = `${header}.${toBase64Url(payload)}.`;

        await expect(verifyAccessToken(unsigned)).rejects.toMatchObject(unauthenticated);
    });

    it('rejects a token signed with a different secret', async () => {
        const { kid } = decodeProtectedHeader(await signAccessToken(operatorAdmin));
        const attackerKey = new TextEncoder().encode('attacker'.repeat(6));

        const forged = await new SignJWT({ role: 'PLATFORM_ADMIN', org: null })
            .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid })
            .setSubject(operatorAdmin.userId)
            .setIssuer('baypulse')
            .setAudience('baypulse-api')
            .setIssuedAt()
            .setExpirationTime('15m')
            .sign(attackerKey);

        await expect(verifyAccessToken(forged)).rejects.toMatchObject(unauthenticated);
    });

    it('reports expiry once the 15 minutes have passed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const token = await signAccessToken(operatorAdmin);

        vi.setSystemTime(Date.now() + (ACCESS_TOKEN_TTL_SECONDS + 10) * 1000);

        await expect(verifyAccessToken(token)).rejects.toMatchObject({
            ...unauthenticated,
            message: 'Access token expired',
        });
    });
});

describe('refresh tokens', () => {
    it('are 256-bit base64url strings stored only as a SHA-256 hex digest', () => {
        const token = newOpaqueToken();

        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(newOpaqueToken()).not.toBe(token);
        expect(sha256Hex(token)).toMatch(/^[0-9a-f]{64}$/);
        expect(sha256Hex(token)).toBe(sha256Hex(token));
    });

    it('travel in an httpOnly, SameSite=Strict cookie scoped to the auth routes for 7 days', () => {
        expect(REFRESH_COOKIE_OPTIONS).toEqual({
            httpOnly: true,
            secure: false,
            sameSite: 'strict',
            path: '/api/v1/auth',
            maxAge: 7 * 24 * 60 * 60 * 1000,
        });
    });
});
