import { createHash, randomBytes } from 'node:crypto';

import type { CookieOptions } from 'express';
import { decodeProtectedHeader, errors, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { withTx, type Tx } from '../../infra/db/tx.js';
import { AppError } from '../../shared/app-error.js';
import { newId } from '../../shared/ids.js';

export interface AccessClaims {
    userId: string;
    role: UserRole | null;
    orgId: string | null;
}

export type RotationResult =
    | { outcome: 'rotated'; userId: string; refreshToken: string }
    | { outcome: 'reused'; userId: string; familyId: string }
    | { outcome: 'invalid' };

interface NewRefreshToken {
    id: string;
    userId: string;
    familyId: string;
}

interface PresentedToken {
    id: string;
    userId: string;
    familyId: string;
    revoked: boolean;
    replaced: boolean;
    expired: boolean;
}

export const ACCESS_TOKEN_TTL_SECONDS = 900;
export const REFRESH_COOKIE_NAME = 'rt';

const REFRESH_TOKEN_TTL_DAYS = 7;
const ISSUER = 'baypulse';
const AUDIENCE = 'baypulse-api';

export const newOpaqueToken = (): string => randomBytes(32).toString('base64url');

// A fast hash is enough for opaque tokens: they already carry 256 bits of entropy, so a leaked
// hash cannot be brute-forced back into a usable token.
export const sha256Hex = (value: string): string => {
    return createHash('sha256').update(value).digest('hex');
};

const accessKey = new TextEncoder().encode(env.JWT_ACCESS_SECRET);

// Short fingerprint of the current signing secret sent as kid; rotating the secret invalidates
// existing access tokens (multi-key rotation would need a kid -> key map here)
const ACCESS_KEY_ID = sha256Hex(env.JWT_ACCESS_SECRET).slice(0, 16);

const accessClaimsSchema = z.object({
    sub: z.uuid(),
    role: z.enum(UserRole).nullable(),
    org: z.uuid().nullable(),
});

export const REFRESH_COOKIE_OPTIONS: CookieOptions = {
    httpOnly: true,
    // Safari refuses Secure cookies on http://localhost, so the flag is production-only.
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    // The browser sends the cookie to the auth routes only, never to the rest of the API.
    path: '/api/v1/auth',
    maxAge: REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
};

export const signAccessToken = async (claims: AccessClaims): Promise<string> => {
    return new SignJWT({ role: claims.role, org: claims.orgId })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: ACCESS_KEY_ID })
        .setSubject(claims.userId)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
        .sign(accessKey);
};

export const verifyAccessToken = async (token: string): Promise<AccessClaims> => {
    let payload: JWTPayload;

    try {
        const header = decodeProtectedHeader(token);

        if (header.kid !== ACCESS_KEY_ID) {
            throw new Error('Unknown signing key');
        }

        // The algorithm allow-list rejects alg=none and any asymmetric-key confusion attempt.
        const verified = await jwtVerify(token, accessKey, {
            algorithms: ['HS256'],
            issuer: ISSUER,
            audience: AUDIENCE,
            typ: 'JWT',
            clockTolerance: 5,
        });
        payload = verified.payload;
    } catch (error) {
        const expired = error instanceof errors.JWTExpired;
        const message = expired ? 'Access token expired' : 'Invalid access token';
        throw new AppError('UNAUTHENTICATED', message, 401);
    }

    const claims = accessClaimsSchema.safeParse(payload);

    if (!claims.success) {
        throw new AppError('UNAUTHENTICATED', 'Invalid access token', 401);
    }

    return { userId: claims.data.sub, role: claims.data.role, orgId: claims.data.org };
};

const insertRefreshToken = async (client: Tx, row: NewRefreshToken): Promise<string> => {
    const token = newOpaqueToken();
    const lifetime = `${REFRESH_TOKEN_TTL_DAYS} days`;

    // Expiry comes from the database clock, the same clock that later checks it.
    await client.$executeRaw`
        INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, expires_at)
        VALUES (
            ${row.id}::uuid, ${row.userId}::uuid, ${row.familyId}::uuid,
            ${sha256Hex(token)}, now() + ${lifetime}::interval
        )
    `;

    return token;
};

/** Starts a new session family at login and returns the raw token for the cookie. */
export const issueRefreshToken = async (userId: string): Promise<string> => {
    // The first token's id doubles as the family id, so its row can serve as the family lock.
    const id = newId();
    return insertRefreshToken(prisma, { id, userId, familyId: id });
};

const lockPresentedToken = async (tx: Tx, tokenHash: string): Promise<PresentedToken | null> => {
    const owner = await tx.refreshToken.findUnique({
        where: { tokenHash },
        select: { familyId: true },
    });

    if (owner === null) {
        return null;
    }

    // Rotation, reuse revocation and logout all lock the family's first row before reading, so
    // they run one at a time per family and each one sees the previous one's committed result.
    await tx.$queryRaw`
        SELECT id FROM refresh_tokens WHERE id = ${owner.familyId}::uuid FOR UPDATE
    `;

    const rows = await tx.$queryRaw<PresentedToken[]>`
        SELECT id, user_id AS "userId", family_id AS "familyId",
               revoked_at IS NOT NULL AS revoked,
               replaced_by_id IS NOT NULL AS replaced,
               expires_at <= now() AS expired
        FROM refresh_tokens
        WHERE token_hash = ${tokenHash}
    `;

    return rows[0] ?? null;
};

const revokeFamilyRows = async (tx: Tx, familyId: string): Promise<void> => {
    await tx.$executeRaw`
        UPDATE refresh_tokens SET revoked_at = now()
        WHERE family_id = ${familyId}::uuid AND revoked_at IS NULL
    `;
};

/**
 * Single-use rotation. A valid token is replaced by a new one in the same family. A token that
 * was already replaced means two parties hold copies of it (the client and possibly an attacker);
 * the server cannot tell which one is legitimate, so the whole family is revoked.
 */
export const rotateRefreshToken = async (presentedToken: string): Promise<RotationResult> => {
    const tokenHash = sha256Hex(presentedToken);

    // Outcomes are returned rather than thrown: throwing would roll back the family revocation.
    return withTx(async (tx): Promise<RotationResult> => {
        const presented = await lockPresentedToken(tx, tokenHash);

        if (presented === null) {
            return { outcome: 'invalid' };
        }

        if (presented.replaced) {
            await revokeFamilyRows(tx, presented.familyId);
            return { outcome: 'reused', userId: presented.userId, familyId: presented.familyId };
        }

        if (presented.revoked || presented.expired) {
            return { outcome: 'invalid' };
        }

        const nextId = newId();
        const refreshToken = await insertRefreshToken(tx, {
            id: nextId,
            userId: presented.userId,
            familyId: presented.familyId,
        });

        await tx.$executeRaw`
            UPDATE refresh_tokens SET revoked_at = now(), replaced_by_id = ${nextId}::uuid
            WHERE id = ${presented.id}::uuid
        `;

        return { outcome: 'rotated', userId: presented.userId, refreshToken };
    });
};

/** Revokes every live token in the presented token's family (logout, suspended organization). */
export const revokeRefreshFamily = async (presentedToken: string): Promise<void> => {
    const tokenHash = sha256Hex(presentedToken);

    await withTx(async (tx) => {
        const presented = await lockPresentedToken(tx, tokenHash);

        if (presented !== null) {
            await revokeFamilyRows(tx, presented.familyId);
        }
    });
};
