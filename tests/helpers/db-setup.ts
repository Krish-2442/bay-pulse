import { afterAll, beforeEach } from 'vitest';

import { closeDatabase } from '../../src/infra/db/prisma-client.js';
import { redis } from '../../src/infra/redis/redis-client.js';
import { ownerPool } from './db-fixtures.js';

const clearRateLimitCounters = async (): Promise<void> => {
    const keys: string[] = [];

    for await (const batch of redis.scanStream({ match: 'rl:*', count: 200 })) {
        keys.push(...(batch as string[]));
    }

    if (keys.length > 0) {
        await redis.unlink(...keys);
    }
};

// Every test starts with a fresh request budget: all supertest calls share one client IP, so
// the 20-per-minute auth limit would otherwise carry over from one test to the next.
beforeEach(async () => {
    if (redis.status === 'ready') {
        await clearRateLimitCounters();
    }
});

afterAll(async () => {
    await Promise.all([closeDatabase(), ownerPool.end()]);
});
