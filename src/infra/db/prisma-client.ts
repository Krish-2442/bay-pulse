import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../../generated/prisma/client.js';
import { pgPool } from './pg-pool.js';

// Prisma and the readiness probe share one pool, so a process never opens more than its max.
export const prisma = new PrismaClient({ adapter: new PrismaPg(pgPool) });

// An external pool is not ended by $disconnect (disposeExternalPool defaults to false).
export const closeDatabase = async (): Promise<void> => {
    await prisma.$disconnect();
    await pgPool.end();
};
