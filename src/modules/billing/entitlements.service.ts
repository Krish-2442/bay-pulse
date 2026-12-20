import { z } from 'zod';

import { OrgStatus, OrgType } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { redis } from '../../infra/redis/redis-client.js';
import { createLogger } from '../../shared/logger.js';

export type PlanTier = 'FREE' | 'PRO';

/** Pro-only capabilities: requireFeature guards their routes, services check jobs directly. */
export type Feature = 'outboundWebhooks' | 'monthlyStatements';

export interface PlanLimits {
    requestsPerMinute: number;
    bookingHorizonDays: number;
}

/** The `ent:{orgId}` document every authenticated request of an organization member reads. */
export interface Entitlements {
    type: OrgType;
    status: OrgStatus;
    plan: PlanTier;
    limits: PlanLimits;
}

/** One organization row plus the seconds left in its current Pro period (null when none). */
export interface EntitlementsRow {
    type: OrgType;
    status: OrgStatus;
    proSecondsLeft: number | null;
}

type CacheLookup =
    | { outcome: 'hit'; entitlements: Entitlements }
    | { outcome: 'miss' }
    | { outcome: 'unavailable' };

export const ENTITLEMENTS_TTL_SECONDS = 300;

/** Free operators run one bookable facility with at most 4 active doors; Pro has no cap. */
export const FREE_PLAN_FACILITY_LIMIT = 1;
export const FREE_PLAN_ACTIVE_DOOR_LIMIT = 4;

export const FREE_LIMITS: PlanLimits = { requestsPerMinute: 60, bookingHorizonDays: 7 };
export const PRO_LIMITS: PlanLimits = { requestsPerMinute: 600, bookingHorizonDays: 30 };

const logger = createLogger('entitlements');

const entitlementsSchema = z.object({
    type: z.enum(OrgType),
    status: z.enum(OrgStatus),
    plan: z.enum(['FREE', 'PRO']),
    limits: z.object({
        requestsPerMinute: z.int().positive(),
        bookingHorizonDays: z.int().positive(),
    }),
});

export const entitlementsKey = (orgId: string): string => `ent:${orgId}`;

/** Carriers never subscribe, so only an operator with a current period is on Pro. */
export const buildEntitlements = (row: EntitlementsRow): Entitlements => {
    if (row.type === OrgType.OPERATOR && row.proSecondsLeft !== null) {
        return { type: row.type, status: row.status, plan: 'PRO', limits: { ...PRO_LIMITS } };
    }

    return { type: row.type, status: row.status, plan: 'FREE', limits: { ...FREE_LIMITS } };
};

/** 300 s, but never past the end of the paid period, even if the expiry job runs late. */
export const cacheTtlSeconds = (proSecondsLeft: number | null): number => {
    if (proSecondsLeft === null) {
        return ENTITLEMENTS_TTL_SECONDS;
    }

    return Math.max(1, Math.min(ENTITLEMENTS_TTL_SECONDS, proSecondsLeft));
};

const parseCached = (raw: string): Entitlements | null => {
    try {
        const parsed = entitlementsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
};

const lookupCache = async (key: string): Promise<CacheLookup> => {
    let raw: string | null;

    try {
        raw = await redis.get(key);
    } catch (error) {
        logger.warn({ err: error, key }, 'Entitlements cache unreachable; reading PostgreSQL');
        return { outcome: 'unavailable' };
    }

    if (raw === null) {
        return { outcome: 'miss' };
    }

    // A corrupted entry, or one written by an older release, is rebuilt from PostgreSQL.
    const entitlements = parseCached(raw);
    return entitlements === null ? { outcome: 'miss' } : { outcome: 'hit', entitlements };
};

const loadEntitlementsRow = async (orgId: string): Promise<EntitlementsRow | null> => {
    // The DB clock decides "current", like every other time guard; the exclusion constraint
    // allows at most one period that contains now().
    const rows = await prisma.$queryRaw<EntitlementsRow[]>`
        SELECT o.type::text AS type,
               o.status::text AS status,
               (SELECT ceil(extract(epoch FROM s.period_end - now()))::int
                  FROM subscriptions s
                 WHERE s.organization_id = o.id
                   AND s.period_start <= now()
                   AND now() < s.period_end
                 LIMIT 1) AS "proSecondsLeft"
          FROM organizations o
         WHERE o.id = ${orgId}::uuid
    `;

    return rows[0] ?? null;
};

const writeCache = async (key: string, value: Entitlements, ttlSeconds: number): Promise<void> => {
    try {
        await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
        logger.warn({ err: error, key }, 'Entitlements cache write failed');
    }
};

/**
 * Cache-aside read: Redis first; on a miss, PostgreSQL, then the answer is cached. While Redis
 * is unreachable PostgreSQL answers alone, so an outage never locks anyone out.
 * Returns null when the organization does not exist.
 */
export const getEntitlements = async (orgId: string): Promise<Entitlements | null> => {
    const key = entitlementsKey(orgId);
    const cached = await lookupCache(key);

    if (cached.outcome === 'hit') {
        return cached.entitlements;
    }

    const row = await loadEntitlementsRow(orgId);

    if (row === null) {
        return null;
    }

    const entitlements = buildEntitlements(row);

    // Skipped while Redis is unreachable: a second timed-out command would only add latency.
    if (cached.outcome === 'miss') {
        await writeCache(key, entitlements, cacheTtlSeconds(row.proSecondsLeft));
    }

    return entitlements;
};

/**
 * Drops the cached entitlements. Call it after the commit that changed status or plan, never
 * before: a request could re-cache the old row between the delete and the commit.
 */
export const invalidateEntitlements = async (orgId: string): Promise<void> => {
    try {
        await redis.del(entitlementsKey(orgId));
    } catch (error) {
        // The committed change stands: getEntitlements reads PostgreSQL while Redis is
        // unreachable, and the 300 s TTL bounds any entry that survives.
        logger.error({ err: error, orgId }, 'Entitlements cache invalidation failed');
    }
};
