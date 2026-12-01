import pg from 'pg';

import { env } from '../../config/env.js';
import { withTimeout } from '../../shared/timeout.js';

export const pgPool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 10,
    // Bounded so a hung database cannot pile up waiting clients behind readiness probes.
    connectionTimeoutMillis: 2_000,
    idleTimeoutMillis: 30_000,
});

export const pingDatabase = async (timeoutMs: number): Promise<void> => {
    await withTimeout(pgPool.query('SELECT 1'), timeoutMs, 'postgres ping');
};
