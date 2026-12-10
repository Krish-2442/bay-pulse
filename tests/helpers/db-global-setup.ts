import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { Redis } from 'ioredis';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const PRISMA_CLI = createRequire(import.meta.url).resolve('prisma/build/index.js');

// Dropping a schema is only ever allowed on a local, disposable *_test database.
const assertDisposable = (url: URL): void => {
    const target = `${url.host}${url.pathname}`;

    if (!LOCAL_HOSTS.has(url.hostname) || !url.pathname.endsWith('_test')) {
        throw new Error(`Refusing to reset ${target}: not a local *_test database`);
    }
};

const resetSchema = async (connectionString: string): Promise<void> => {
    const client = new pg.Client({ connectionString });

    try {
        await client.connect();
    } catch (error) {
        const hint = 'Cannot reach the test database; start it with: docker compose up -d';
        throw new Error(hint, { cause: error });
    }

    try {
        await client.query('DROP SCHEMA IF EXISTS public CASCADE');
        await client.query('CREATE SCHEMA public');
    } finally {
        await client.end();
    }
};

const applyMigrations = (connectionString: string): void => {
    const env = { ...process.env, MIGRATE_DATABASE_URL: connectionString, CHECKPOINT_DISABLE: '1' };

    try {
        execFileSync(process.execPath, [PRISMA_CLI, 'migrate', 'deploy'], { env, stdio: 'pipe' });
    } catch (error) {
        const output = error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
        throw new Error(`prisma migrate deploy failed on the test database\n${output}`, {
            cause: error,
        });
    }
};

/**
 * Booking tests queue real BullMQ jobs that no worker consumes. Flushing the test keyspace each run
 * keeps them from piling up against the shared 128 MB noeviction limit. Database 1 only: the
 * development keyspace (database 0) is never touched.
 */
const flushTestRedis = async (redisUrl: string): Promise<void> => {
    const url = new URL(redisUrl);

    if (!LOCAL_HOSTS.has(url.hostname) || url.pathname !== '/1') {
        throw new Error(`Refusing to flush ${url.host}${url.pathname}: not local database 1`);
    }

    const client = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });

    try {
        await client.connect();
        await client.flushdb();
    } catch (error) {
        throw new Error('Cannot reach the test Redis; start it with: docker compose up -d', {
            cause: error,
        });
    } finally {
        client.disconnect();
    }
};

// Every run starts from an empty schema, so the suite also proves the migrations apply from zero.
const setup = async (project: TestProject): Promise<void> => {
    const migrateUrl = project.config.env?.MIGRATE_DATABASE_URL;
    const redisUrl = project.config.env?.REDIS_URL;

    if (migrateUrl === undefined || redisUrl === undefined) {
        throw new Error('MIGRATE_DATABASE_URL and REDIS_URL must be set for the db test project');
    }

    assertDisposable(new URL(migrateUrl));
    await resetSchema(migrateUrl);
    applyMigrations(migrateUrl);
    await flushTestRedis(redisUrl);
};

export default setup;
