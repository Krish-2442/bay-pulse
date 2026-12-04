import type { RedisKey, Result } from 'ioredis';

import { newId } from '../../shared/ids.js';
import { redis } from './redis-client.js';

declare module 'ioredis' {
    interface RedisCommander<Context> {
        slidingWindowLimit(
            key: RedisKey,
            windowMs: number,
            limit: number,
            member: string,
        ): Result<[number, number, number], Context>;
    }
}

export interface SlidingWindowResult {
    allowed: boolean;
    remaining: number;
    retryAfterMs: number;
}

/**
 * Check and record in one step. Redis runs a script without interleaving any other client's
 * command, so two API processes can never both read "59 of 60 used" and both record a request.
 * The clock is Redis's own TIME, shared by every API process. The `#!lua` header makes Redis 7
 * check the memory limit once, before the first line: under `noeviction` a full Redis rejects
 * the whole script instead of letting it keep writing after its first (trim) command.
 * Returns {allowed (1 or 0), requests counted in the window, retry delay in ms}.
 */
export const SLIDING_WINDOW_LUA = `#!lua
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
local used = redis.call('ZCARD', KEYS[1])
if used >= limit then
    local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
    local retry = window
    if #oldest >= 2 then
        retry = math.max(1, tonumber(oldest[2]) + window - now)
    end
    return {0, used, retry}
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return {1, used + 1, 0}
`;

// Registers redis.slidingWindowLimit(): EVALSHA, with an automatic EVAL fallback on NOSCRIPT
// (the server's script cache is empty after every Redis restart).
redis.defineCommand('slidingWindowLimit', { numberOfKeys: 1, lua: SLIDING_WINDOW_LUA });

/** Spends one request from the sorted-set counter at `key`, or reports how long to wait. */
export const consumeSlidingWindow = async (
    key: string,
    limit: number,
    windowMs: number,
): Promise<SlidingWindowResult> => {
    // Fresh server-side member per call: a client-chosen value such as X-Request-ID could be
    // repeated, and ZADD with an existing member only moves it instead of counting again.
    const member = newId();
    const [allowed, used, retryAfterMs] = await redis.slidingWindowLimit(
        key,
        windowMs,
        limit,
        member,
    );

    return {
        allowed: allowed === 1,
        remaining: Math.max(0, limit - used),
        retryAfterMs,
    };
};
