import { Redis } from 'ioredis';

import { env } from '../../config/env.js';
import { withTimeout } from '../../shared/timeout.js';

// lazyConnect: importing this module never opens a socket (unit tests, scripts); the process entry
// point calls connect(). Commands reject immediately while Redis is down instead of queueing.
export const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    commandTimeout: 1_000,
    maxRetriesPerRequest: 1,
});

export const pingRedis = async (timeoutMs: number): Promise<void> => {
    await withTimeout(redis.ping(), timeoutMs, 'redis ping');
};

// QUIT needs a live connection; while reconnecting, disconnect() also stops the retry loop.
export const closeRedis = async (): Promise<void> => {
    if (redis.status === 'ready') {
        await redis.quit();
        return;
    }

    redis.disconnect();
};
