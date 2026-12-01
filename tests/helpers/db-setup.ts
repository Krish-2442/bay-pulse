import { afterAll } from 'vitest';

import { closeDatabase } from '../../src/infra/db/prisma-client.js';
import { ownerPool } from './db-fixtures.js';

afterAll(async () => {
    await Promise.all([closeDatabase(), ownerPool.end()]);
});
