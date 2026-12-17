import { readFileSync } from 'node:fs';

import dotenv from 'dotenv';
import { defineConfig } from 'vitest/config';

// Tests run against the committed template so results never depend on a developer's private .env.
const templateEnv = dotenv.parse(readFileSync('.env.example', 'utf8'));
const testEnv = { ...templateEnv, NODE_ENV: 'test', LOG_LEVEL: 'silent' };

const onTestDatabase = (url: string | undefined): string => {
    if (url === undefined) {
        throw new Error('.env.example must define DATABASE_URL and MIGRATE_DATABASE_URL');
    }

    const testUrl = new URL(url);
    testUrl.pathname = '/baypulse_test';
    return testUrl.toString();
};

// Logical database 1 keeps keys written by tests out of the development keyspace (database 0).
const onTestRedis = (url: string | undefined): string => {
    if (url === undefined) {
        throw new Error('.env.example must define REDIS_URL');
    }

    const testUrl = new URL(url);
    testUrl.pathname = '/1';
    return testUrl.toString();
};

export default defineConfig({
    test: {
        environment: 'node',
        env: testEnv,
        projects: [
            {
                extends: true,
                test: {
                    // No external services (HTTP tests stub dependencies); CI runs this project.
                    name: 'unit',
                    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
                },
            },
            {
                extends: true,
                test: {
                    name: 'db',
                    // Race tests share this project: one schema reset, and files never overlap.
                    include: ['tests/db/**/*.test.ts', 'tests/race/**/*.test.ts'],
                    env: {
                        ...testEnv,
                        DATABASE_URL: onTestDatabase(templateEnv.DATABASE_URL),
                        MIGRATE_DATABASE_URL: onTestDatabase(templateEnv.MIGRATE_DATABASE_URL),
                        REDIS_URL: onTestRedis(templateEnv.REDIS_URL),
                        // Test PDFs never land in the bucket the local app serves from.
                        S3_BUCKET: 'baypulse-test-documents',
                    },
                    globalSetup: ['tests/helpers/db-global-setup.ts'],
                    setupFiles: ['tests/helpers/db-setup.ts'],
                    // One file at a time bounds connections and keeps lock timings predictable.
                    fileParallelism: false,
                },
            },
        ],
    },
});
