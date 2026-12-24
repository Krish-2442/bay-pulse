import pg from 'pg';

import { env } from '../../config/env.js';
import { withTimeout } from '../../shared/timeout.js';

// Statement, lock and idle-in-transaction timeouts are role settings (docker/postgres/init.sql),
// so PostgreSQL enforces them for every session, even behind a connection pooler.
export const pgPool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    application_name: 'baypulse',
    max: 10,
    // Bounded so a hung database cannot pile up waiting clients behind readiness probes.
    connectionTimeoutMillis: env.DATABASE_CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
});

export const pingDatabase = async (timeoutMs: number): Promise<void> => {
    await withTimeout(pgPool.query('SELECT 1'), timeoutMs, 'postgres ping');
};
