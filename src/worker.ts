// Must stay the first import so BigInt serialization exists before any other module runs.
import './shared/bigint-json.js';

import { env } from './config/env.js';
import { createLogger } from './shared/logger.js';

const logger = createLogger('worker');

// Queue workers will own the process lifetime; until they exist this timer keeps the loop alive.
const keepAlive = setInterval(() => undefined, 60_000);

let stopping = false;

const shutdown = (signal: NodeJS.Signals): void => {
    if (stopping) {
        return;
    }

    stopping = true;
    logger.info({ signal }, 'Worker shutting down');
    clearInterval(keepAlive);
    process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

logger.info({ nodeEnv: env.NODE_ENV }, 'Worker started with no queues registered');
