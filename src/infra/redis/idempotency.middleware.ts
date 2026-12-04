import { createHash } from 'node:crypto';

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';

import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import { redis } from './redis-client.js';

/** Whose keyspace a key lives in (the caller's organization), so tenants never collide. */
export type IdempotencyScope = (res: Response) => string;

export interface FingerprintInput {
    method: string;
    route: string;
    params: unknown;
    body: unknown;
}

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const IN_FLIGHT_TTL_MS = 60_000;
export const DONE_TTL_SECONDS = 24 * 60 * 60;

// Long enough to rule out accidental reuse (a UUID is 36 characters), safe inside a Redis key.
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

const recordSchema = z.discriminatedUnion('state', [
    z.object({ state: z.literal('IN_FLIGHT'), fingerprint: z.string() }),
    z.object({
        state: z.literal('DONE'),
        fingerprint: z.string(),
        status: z.int(),
        body: z.unknown(),
    }),
]);

type IdempotencyRecord = z.infer<typeof recordSchema>;

const logger = createLogger('idempotency');

const sortKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        return value.map(sortKeys);
    }

    if (value === null || typeof value !== 'object') {
        return value;
    }

    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};

    for (const key of Object.keys(source).sort()) {
        sorted[key] = sortKeys(source[key]);
    }

    return sorted;
};

/** JSON with object keys sorted at every depth, so {a, b} and {b, a} give the same text. */
export const canonicalJson = (value: unknown): string => {
    return JSON.stringify(sortKeys(value));
};

/** SHA-256 of what the request asks for; a retry must match it exactly to be replayed. */
export const requestFingerprint = (input: FingerprintInput): string => {
    const payload = canonicalJson({ params: input.params, body: input.body ?? null });
    const material = `${input.method}\n${input.route}\n${payload}`;

    return createHash('sha256').update(material).digest('hex');
};

// The pattern (/facilities/:fid/appointments), not the concrete path: ids already sit in params.
const routePattern = (req: Request): string => {
    const pattern: unknown = req.route?.path;
    return `${req.baseUrl}${typeof pattern === 'string' ? pattern : req.path}`;
};

const readIdempotencyKey = (req: Request): string => {
    const key = req.get(IDEMPOTENCY_HEADER);

    if (key === undefined || !KEY_PATTERN.test(key)) {
        const message = `${IDEMPOTENCY_HEADER} header must be 16-128 characters: A-Z a-z 0-9 _ -`;
        throw new AppError('VALIDATION_FAILED', message, 400, { header: IDEMPOTENCY_HEADER });
    }

    return key;
};

const unavailable = (error: unknown, redisKey: string): AppError => {
    // Fail closed: running the request without a claim could execute a retry twice.
    logger.error({ err: error, key: redisKey }, 'Idempotency store unavailable; refusing request');
    const message = 'Service temporarily unavailable, try again shortly';
    return new AppError('DEPENDENCY_UNAVAILABLE', message, 503);
};

const claim = async (redisKey: string, fingerprint: string): Promise<boolean> => {
    const inFlight: IdempotencyRecord = { state: 'IN_FLIGHT', fingerprint };

    try {
        // NX: of any number of concurrent requests with this key, exactly one gets 'OK'.
        // PX: a crashed process cannot hold the key forever.
        const reply = await redis.set(
            redisKey,
            JSON.stringify(inFlight),
            'PX',
            IN_FLIGHT_TTL_MS,
            'NX',
        );
        return reply === 'OK';
    } catch (error) {
        throw unavailable(error, redisKey);
    }
};

const readRecord = async (redisKey: string): Promise<IdempotencyRecord | null> => {
    let stored: string | null;

    try {
        stored = await redis.get(redisKey);
    } catch (error) {
        throw unavailable(error, redisKey);
    }

    return stored === null ? null : recordSchema.parse(JSON.parse(stored));
};

const inProgress = (res: Response): AppError => {
    res.setHeader('Retry-After', '1');
    const message = 'A request with this Idempotency-Key is still being processed';
    return new AppError('REQUEST_IN_PROGRESS', message, 409);
};

/** Someone else holds the key: replay their result, or explain why we cannot. */
const answerDuplicate = async (
    redisKey: string,
    fingerprint: string,
    res: Response,
): Promise<void> => {
    const record = await readRecord(redisKey);

    // The holder failed with a 5xx (key deleted) or its claim expired between our two calls.
    if (record === null) {
        throw inProgress(res);
    }

    if (record.fingerprint !== fingerprint) {
        const message = 'This Idempotency-Key was already used for a different request';
        throw new AppError('IDEMPOTENCY_KEY_REUSED', message, 422);
    }

    if (record.state === 'IN_FLIGHT') {
        throw inProgress(res);
    }

    res.setHeader('Idempotent-Replayed', 'true');

    if (record.body === null || record.body === undefined) {
        res.status(record.status).end();
        return;
    }

    res.status(record.status).json(record.body);
};

const settle = async (
    redisKey: string,
    fingerprint: string,
    status: number,
    body: unknown,
): Promise<void> => {
    try {
        // A 5xx means the work did not complete (transactions roll back), so a retry with the
        // same key must run it again instead of replaying the failure for 24 hours.
        if (status >= 500) {
            await redis.del(redisKey);
            return;
        }

        const done: IdempotencyRecord = { state: 'DONE', fingerprint, status, body: body ?? null };
        await redis.set(redisKey, JSON.stringify(done), 'EX', DONE_TTL_SECONDS);
    } catch (error) {
        // The response still goes out; the IN_FLIGHT claim expires by itself within 60 s.
        logger.error({ err: error, key: redisKey }, 'Idempotency result not saved');
    }
};

const recordResponse = (
    res: Response,
    next: NextFunction,
    redisKey: string,
    fingerprint: string,
): void => {
    const sendJson = res.json.bind(res);
    let settled = false;

    // DONE is saved before the body leaves, so a retry that arrives right after gets a replay.
    res.json = (body: unknown): Response => {
        settled = true;
        settle(redisKey, fingerprint, res.statusCode, body)
            .then(() => {
                sendJson(body);
            })
            .catch(next);
        return res;
    };

    // A response without a JSON body (204, empty 202) is recorded once it has been sent.
    res.on('finish', () => {
        if (!settled) {
            settled = true;
            void settle(redisKey, fingerprint, res.statusCode, null);
        }
    });
};

/**
 * Stripe-style idempotency for write routes. The first request claims
 * `idem:{scope}:{key}` and runs; a retry with the same key and the same request replays the
 * saved response; the same key with a different request is refused with 422; a retry that
 * arrives while the first is still running gets 409 and `Retry-After: 1`.
 */
export const idempotency = (scopeOf: IdempotencyScope): RequestHandler => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const key = readIdempotencyKey(req);
        const redisKey = `idem:${scopeOf(res)}:${key}`;
        const fingerprint = requestFingerprint({
            method: req.method,
            route: routePattern(req),
            params: req.params,
            body: req.body,
        });

        const claimed = await claim(redisKey, fingerprint);

        if (!claimed) {
            await answerDuplicate(redisKey, fingerprint, res);
            return;
        }

        recordResponse(res, next, redisKey, fingerprint);
        next();
    };
};
