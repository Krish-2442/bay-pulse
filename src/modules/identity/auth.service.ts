import { z } from 'zod';

import { env } from '../../config/env.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { OrgStatus, type OrgType, type UserRole } from '../../generated/prisma/enums.js';
import type { ValidationIssue } from '../../http/validate.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { verifyEmailUrl } from '../../infra/mail/email-links.js';
import { sendMail } from '../../infra/mail/mailer.js';
import { redis } from '../../infra/redis/redis-client.js';
import { AppError } from '../../shared/app-error.js';
import { newId } from '../../shared/ids.js';
import { createLogger } from '../../shared/logger.js';
import { dummyPasswordHash, hashPassword, verifyPassword } from '../../shared/password.js';
import type {
    CurrentUser,
    LoginBody,
    RegisterBody,
    Session,
    VerifyEmailBody,
} from './identity.validation.js';
import {
    ACCESS_TOKEN_TTL_SECONDS,
    issueRefreshToken,
    newOpaqueToken,
    revokeRefreshFamily,
    rotateRefreshToken,
    sha256Hex,
    signAccessToken,
} from './token.service.js';

/** The session body for the response, plus the raw refresh token that only goes in the cookie. */
export interface IssuedSession {
    session: Session;
    refreshToken: string;
}

interface UserWithOrganization {
    id: string;
    email: string;
    displayName: string;
    role: UserRole | null;
    emailVerifiedAt: Date | null;
    organization: { id: string; name: string; type: OrgType; status: OrgStatus } | null;
}

const VERIFY_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const VERIFY_COOLDOWN_SECONDS = 60 * 60;
const SIGNUP_COUNTER_TTL_SECONDS = 48 * 60 * 60;

const logger = createLogger('auth');

export const signupCounterKey = (now: Date): string => {
    return `signup:${now.toISOString().slice(0, 10)}`;
};

export const verifyCooldownKey = (email: string): string => {
    return `verify_cooldown:${sha256Hex(email)}`;
};

const secondsUntilUtcMidnight = (now: Date): number => {
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    return Math.ceil((midnight - now.getTime()) / 1000);
};

/** Counts today's (UTC) registrations; over the cap the caller gets 429 until midnight. */
const claimSignupSlot = async (limit: number): Promise<void> => {
    const now = new Date();
    const key = signupCounterKey(now);
    const used = await redis.incr(key);

    if (used === 1) {
        await redis.expire(key, SIGNUP_COUNTER_TTL_SECONDS);
    }

    if (used > limit) {
        const retryAfterSeconds = secondsUntilUtcMidnight(now);
        throw new AppError('RATE_LIMITED', 'Sign-ups are paused until tomorrow', 429, {
            retryAfterSeconds,
        });
    }
};

const currentUserSelect = {
    id: true,
    email: true,
    displayName: true,
    role: true,
    emailVerifiedAt: true,
    organization: { select: { id: true, name: true, type: true, status: true } },
} satisfies Prisma.UserSelect;

// A verification link activates exactly the password hash it was issued for.
const verificationSchema = z.object({
    userId: z.uuid(),
    credential: z.string().regex(/^[0-9a-f]{64}$/),
});

const invalidVerificationLink = (): AppError => {
    const issue: ValidationIssue = {
        location: 'body',
        path: 'token',
        code: 'invalid_token',
        message: 'Verification link is invalid or has expired',
    };

    return new AppError('VALIDATION_FAILED', issue.message, 400, { issues: [issue] });
};

const sessionExpired = (): AppError => {
    return new AppError('UNAUTHENTICATED', 'Session expired; sign in again', 401);
};

const orgSuspended = (): AppError => {
    return new AppError('ORG_SUSPENDED', 'Your organization is suspended', 403);
};

const toCurrentUser = (user: UserWithOrganization): CurrentUser => {
    return {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        emailVerified: user.emailVerifiedAt !== null,
        organization: user.organization,
    };
};

const buildSession = async (user: CurrentUser): Promise<Session> => {
    const accessToken = await signAccessToken({
        userId: user.id,
        role: user.role,
        orgId: user.organization?.id ?? null,
    });

    return { accessToken, tokenType: 'Bearer', expiresIn: ACCESS_TOKEN_TTL_SECONDS, user };
};

export const getCurrentUser = async (userId: string): Promise<CurrentUser> => {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: currentUserSelect,
    });

    if (user === null) {
        throw new AppError('UNAUTHENTICATED', 'Account no longer exists', 401);
    }

    return toCurrentUser(user);
};

/**
 * Creates an unverified account, or replaces the password of one that is still unverified (a
 * pending registration), then emails a verification link. A verified account is never touched
 * and the caller gets the same 202 either way, so this endpoint cannot reveal who has an account.
 */
export const register = async (input: RegisterBody): Promise<void> => {
    // Hashing before any lookup makes new and existing emails cost the same time.
    const passwordHash = await hashPassword(input.password);
    const signupLimit = env.SIGNUP_DAILY_LIMIT;

    if (signupLimit !== undefined) {
        // A repeat within the hour changes nothing and sends nothing, but still answers 202.
        if ((await redis.exists(verifyCooldownKey(input.email))) === 1) {
            return;
        }

        await claimSignupSlot(signupLimit);
    }

    // One atomic upsert: concurrent registrations of the same email cannot both insert, and the
    // WHERE clause skips verified accounts, which then return no row.
    const rows = await prisma.$queryRaw<{ id: string }[]>`
        INSERT INTO users (id, email, password_hash, display_name)
        VALUES (${newId()}::uuid, ${input.email}, ${passwordHash}, ${input.displayName})
        ON CONFLICT (email) DO UPDATE
            SET password_hash = EXCLUDED.password_hash, display_name = EXCLUDED.display_name
            WHERE users.email_verified_at IS NULL
        RETURNING id
    `;
    const pendingUser = rows[0];

    if (pendingUser === undefined) {
        return;
    }

    // Only the SHA-256 of the token is stored, so reading Redis never yields a working link.
    const token = newOpaqueToken();
    const verification = { userId: pendingUser.id, credential: sha256Hex(passwordHash) };
    const key = `verify:${sha256Hex(token)}`;
    await redis.set(key, JSON.stringify(verification), 'EX', VERIFY_TOKEN_TTL_SECONDS);

    await sendMail({
        template: 'verify-email',
        to: input.email,
        data: { displayName: input.displayName, verifyUrl: verifyEmailUrl(token) },
    });

    // Set only after a successful send, so a failed email can be retried straight away.
    if (signupLimit !== undefined) {
        await redis.set(verifyCooldownKey(input.email), '1', 'EX', VERIFY_COOLDOWN_SECONDS);
    }
};

const retireVerificationToken = async (key: string): Promise<void> => {
    try {
        await redis.del(key);
    } catch {
        // The guarded update decides whether the link works, even if Redis keeps it until expiry.
        logger.warn('Could not delete the email verification key from Redis');
    }
};

export const verifyEmail = async (input: VerifyEmailBody): Promise<void> => {
    // A password typo must leave the link usable for the rest of its original lifetime.
    const key = `verify:${sha256Hex(input.token)}`;
    const stored = await redis.get(key);

    if (stored === null) {
        throw invalidVerificationLink();
    }

    const verification = verificationSchema.parse(JSON.parse(stored));
    const user = await prisma.user.findUnique({
        where: { id: verification.userId },
        select: { passwordHash: true, emailVerifiedAt: true },
    });

    if (
        user === null ||
        user.emailVerifiedAt !== null ||
        user.passwordHash === null ||
        sha256Hex(user.passwordHash) !== verification.credential
    ) {
        await retireVerificationToken(key);
        throw invalidVerificationLink();
    }

    const storedHash = user.passwordHash;
    if (!(await verifyPassword(input.password, storedHash))) {
        throw new AppError('UNAUTHENTICATED', 'Incorrect password', 401);
    }

    // A second registration can replace the hash while Argon2 is running.
    const updated = await prisma.$executeRaw`
        UPDATE users SET email_verified_at = now()
        WHERE id = ${verification.userId}::uuid AND email_verified_at IS NULL
          AND password_hash = ${storedHash}
    `;

    await retireVerificationToken(key);
    if (updated !== 1) {
        throw invalidVerificationLink();
    }
};

export const login = async (input: LoginBody): Promise<IssuedSession> => {
    const user = await prisma.user.findUnique({
        where: { email: input.email },
        select: { ...currentUserSelect, passwordHash: true },
    });

    // Unknown emails and password-less (OAuth-only) accounts still pay for one argon2 check.
    const storedHash = user?.passwordHash ?? (await dummyPasswordHash);
    const passwordMatches = await verifyPassword(input.password, storedHash);

    if (user === null || user.passwordHash === null || !passwordMatches) {
        throw new AppError('UNAUTHENTICATED', 'Invalid email or password', 401);
    }

    // Checked only after the password, so these answers never leak to someone without it.
    if (user.emailVerifiedAt === null) {
        throw new AppError('FORBIDDEN', 'Verify your email address before signing in', 403, {
            reason: 'EMAIL_NOT_VERIFIED',
        });
    }

    if (user.organization?.status === OrgStatus.SUSPENDED) {
        throw orgSuspended();
    }

    const currentUser = toCurrentUser(user);
    const refreshToken = await issueRefreshToken(currentUser.id);

    return { session: await buildSession(currentUser), refreshToken };
};

export const refresh = async (presentedToken: string | undefined): Promise<IssuedSession> => {
    if (presentedToken === undefined) {
        throw sessionExpired();
    }

    const rotation = await rotateRefreshToken(presentedToken);

    if (rotation.outcome === 'invalid') {
        throw sessionExpired();
    }

    if (rotation.outcome === 'reused') {
        logger.warn(
            { userId: rotation.userId, familyId: rotation.familyId },
            'Refresh token replayed after rotation; session family revoked',
        );
        throw new AppError('REFRESH_TOKEN_REUSED', 'Session revoked; sign in again', 401);
    }

    const user = await getCurrentUser(rotation.userId);

    if (user.organization?.status === OrgStatus.SUSPENDED) {
        await revokeRefreshFamily(rotation.refreshToken);
        throw orgSuspended();
    }

    return { session: await buildSession(user), refreshToken: rotation.refreshToken };
};

export const logout = async (presentedToken: string | undefined): Promise<void> => {
    if (presentedToken === undefined) {
        return;
    }

    await revokeRefreshFamily(presentedToken);
};
