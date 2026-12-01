import { readFileSync } from 'node:fs';

import dotenv from 'dotenv';
import { defineConfig } from 'vitest/config';

// Tests run against the committed template so results never depend on a developer's private .env.
const templateEnv = dotenv.parse(readFileSync('.env.example', 'utf8'));

export default defineConfig({
    test: {
        include: ['tests/**/*.test.ts'],
        environment: 'node',
        env: { ...templateEnv, NODE_ENV: 'test', LOG_LEVEL: 'silent' },
    },
});
