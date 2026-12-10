import type { CookieOptions, NextFunction, Request, Response } from 'express';

import { env } from '../../config/env.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { BULL_BOARD_PATH } from '../../infra/queue/bull-board.js';
import { redis } from '../../infra/redis/redis-client.js';
import { AppError } from '../../shared/app-error.js';
import { newOpaqueToken, sha256Hex } from './token.service.js';

export const QUEUE_SESSION_COOKIE = 'bb_session';
export const QUEUE_SESSION_TTL_SECONDS = 900;

// 32 random bytes in base64url are always exactly 43 characters.
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The dashboard is plain browser navigation, which cannot send a Bearer header, so a short-lived
 * cookie scoped to the dashboard path stands in for the access token there and nowhere else.
 */
export const QUEUE_SESSION_COOKIE_OPTIONS: CookieOptions = {
    httpOnly: true,
    // Safari refuses Secure cookies on http://localhost, so the flag is production-only.
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: BULL_BOARD_PATH,
    maxAge: QUEUE_SESSION_TTL_SECONDS * 1000,
};

// Only the SHA-256 of the cookie is stored, so reading Redis never yields a working session.
export const queueSessionKey = (token: string): string => `bb_session:${sha256Hex(token)}`;

const redisUnavailable = (): AppError => {
    return new AppError('DEPENDENCY_UNAVAILABLE', 'Session store unavailable, try again', 503);
};

const sessionRequired = (): AppError => {
    const message = 'Open a queue dashboard session first (POST /api/v1/admin/queue-session)';
    return new AppError('UNAUTHENTICATED', message, 401);
};

/** Called by a platform admin with a Bearer token; returns the raw cookie value. */
export const createQueueSession = async (userId: string): Promise<string> => {
    const token = newOpaqueToken();

    try {
        await redis.set(queueSessionKey(token), userId, 'EX', QUEUE_SESSION_TTL_SECONDS);
    } catch {
        throw redisUnavailable();
    }

    return token;
};

const readSessionUserId = async (token: string): Promise<string | null> => {
    try {
        return await redis.get(queueSessionKey(token));
    } catch {
        throw redisUnavailable();
    }
};

/**
 * Guards every dashboard request, including its JSON API calls. The role is re-read from
 * PostgreSQL each time, so an admin who loses the role loses the dashboard on the next click.
 */
export const requireQueueSession = async (
    req: Request,
    _res: Response,
    next: NextFunction,
): Promise<void> => {
    const token: unknown = req.cookies?.[QUEUE_SESSION_COOKIE];

    // A malformed cookie is rejected before any Redis round trip.
    if (typeof token !== 'string' || !SESSION_TOKEN_PATTERN.test(token)) {
        throw sessionRequired();
    }

    const userId = await readSessionUserId(token);

    if (userId === null) {
        throw sessionRequired();
    }

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });

    if (user === null || user.role !== UserRole.PLATFORM_ADMIN) {
        throw new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
    }

    next();
};
