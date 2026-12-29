import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { clientIp, rateLimitAddress } from '../../http/client-ip.js';
import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import { consumeSlidingWindow, type SlidingWindowResult } from './sliding-window-limiter.js';

/** Which counter a request spends, and how many requests that counter allows per window. */
export interface RateLimitRule {
    key: string;
    limit: number;
}

export type RateLimitRuleResolver = (req: Request, res: Response) => Promise<RateLimitRule>;

export const RATE_LIMIT_WINDOW_MS = 60_000;
export const IP_LIMIT_PER_MINUTE = 20;
export const SESSION_LIMIT_PER_MINUTE = 120;

const logger = createLogger('rate-limit');

const spend = async (rule: RateLimitRule): Promise<SlidingWindowResult> => {
    try {
        return await consumeSlidingWindow(rule.key, rule.limit, RATE_LIMIT_WINDOW_MS);
    } catch (error) {
        // Fail closed: without a working counter, a single client could flood PostgreSQL.
        logger.error({ err: error, key: rule.key }, 'Rate limiter unavailable; refusing request');
        throw new AppError(
            'DEPENDENCY_UNAVAILABLE',
            'Service temporarily unavailable, try again shortly',
            503,
        );
    }
};

/**
 * Sliding-window limit over the last 60 seconds. The resolver picks the counter (per IP,
 * organization, user or carrier-operator pair); this middleware only spends from it.
 */
export const rateLimit = (resolveRule: RateLimitRuleResolver): RequestHandler => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const rule = await resolveRule(req, res);
        const result = await spend(rule);

        res.setHeader('RateLimit-Limit', String(rule.limit));
        res.setHeader('RateLimit-Remaining', String(result.remaining));

        if (!result.allowed) {
            // Rounded up: rounding down could send a client back a moment too early.
            res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
            throw new AppError('RATE_LIMITED', 'Too many requests, retry after a short wait', 429);
        }

        next();
    };
};

const ipRule = async (req: Request): Promise<RateLimitRule> => {
    return { key: `rl:ip:${rateLimitAddress(clientIp(req))}`, limit: IP_LIMIT_PER_MINUTE };
};

const sessionRule = async (req: Request): Promise<RateLimitRule> => {
    const key = `rl:session:${rateLimitAddress(clientIp(req))}`;
    return { key, limit: SESSION_LIMIT_PER_MINUTE };
};

/** 20 requests per minute per client IP, for the routes a caller uses before signing in. */
export const rateLimitByIp: RequestHandler = rateLimit(ipRule);

/**
 * Refresh and logout count on their own: every page load refreshes, and an office behind one IP
 * address must not use up its sign-in attempts, or lose the ability to sign out, by reloading.
 */
export const rateLimitSessionByIp: RequestHandler = rateLimit(sessionRule);
