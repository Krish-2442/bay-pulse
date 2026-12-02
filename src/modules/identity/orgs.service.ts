import { z } from 'zod';

import { OrgStatus } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { redis } from '../../infra/redis/redis-client.js';
import { createLogger } from '../../shared/logger.js';

const logger = createLogger('identity');

// The entitlements document also carries type, plan and limits; only the status matters here.
const cachedStatusSchema = z.object({ status: z.enum(OrgStatus) });

const readCachedStatus = async (orgId: string): Promise<OrgStatus | null> => {
    try {
        const cached = await redis.get(`ent:${orgId}`);

        if (cached === null) {
            return null;
        }

        const parsed = cachedStatusSchema.safeParse(JSON.parse(cached));
        return parsed.success ? parsed.data.status : null;
    } catch (error) {
        logger.warn({ err: error, orgId }, 'Entitlements cache unreadable; using PostgreSQL');
        return null;
    }
};

/**
 * Current status of an organization, or null if it does not exist. The `ent:{orgId}` cache is
 * read first; a miss, a malformed entry or an unreachable Redis falls back to PostgreSQL, the
 * source of truth, so a Redis outage never locks users out.
 */
export const readOrgStatus = async (orgId: string): Promise<OrgStatus | null> => {
    const cachedStatus = await readCachedStatus(orgId);

    if (cachedStatus !== null) {
        return cachedStatus;
    }

    const organization = await prisma.organization.findUnique({
        where: { id: orgId },
        select: { status: true },
    });

    return organization?.status ?? null;
};
