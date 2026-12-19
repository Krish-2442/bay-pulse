import { OrgType, UserRole } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import type { Tx } from '../../infra/db/tx.js';
import { redis } from '../../infra/redis/redis-client.js';
import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import type { AccessClaims } from '../identity/token.service.js';
import type {
    Balance,
    BalanceList,
    LedgerEntry,
    LedgerPage,
    LedgerQuery,
} from './ledger.validation.js';

/** One (operator, carrier) pair the caller does business with, with both names. */
interface Counterparty {
    operatorOrgId: string;
    operatorName: string;
    carrierOrgId: string;
    carrierName: string;
}

interface PairSum {
    operatorOrgId: string;
    carrierOrgId: string;
    balancePaise: bigint;
}

/** Which lines a ledger page may show: one carrier, at one operator or at all of them. */
interface LedgerScope {
    operatorOrgId: string | null;
    carrierOrgId: string;
}

interface LedgerRow {
    id: string;
    eventId: string;
    eventType: LedgerEntry['eventType'];
    occurredAt: Date;
    appointmentId: string;
    loadReference: string;
    facilityName: string;
    account: LedgerEntry['account'];
    direction: LedgerEntry['direction'];
    amountPaise: number;
}

type CachedBalances = { outcome: 'read'; values: (number | null)[] } | { outcome: 'unavailable' };

export const BALANCE_TTL_SECONDS = 300;

const PAISE_PATTERN = /^-?\d+$/;

const logger = createLogger('ledger');

export const balanceKey = (operatorOrgId: string, carrierOrgId: string): string => {
    return `bal:${operatorOrgId}:${carrierOrgId}`;
};

/**
 * Drops one pair's cached balance. Call it only after the journal has committed: deleting
 * earlier lets a concurrent reader re-cache the old sum for the full TTL.
 */
export const invalidateBalance = async (
    operatorOrgId: string,
    carrierOrgId: string,
): Promise<void> => {
    const key = balanceKey(operatorOrgId, carrierOrgId);

    try {
        await redis.del(key);
    } catch (error) {
        // The journal stands; the 300 s TTL bounds how long a stale balance can be served.
        logger.error({ err: error, key }, 'Balance cache invalidation failed');
    }
};

/**
 * One pair's balance straight from PostgreSQL (no cache), so checkout can re-sum it inside its
 * transaction after locking the carrier. Positive = the carrier owes the operator.
 */
export const sumPairBalance = async (
    client: Tx,
    operatorOrgId: string,
    carrierOrgId: string,
): Promise<number> => {
    const rows = await client.$queryRaw<{ balancePaise: bigint | null }[]>`
        SELECT SUM(CASE le.direction WHEN 'DEBIT' THEN le.amount_paise ELSE -le.amount_paise END)::bigint
                   AS "balancePaise"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE le.account = 'CARRIER_RECEIVABLE'
           AND f.organization_id = ${operatorOrgId}::uuid
           AND a.carrier_org_id = ${carrierOrgId}::uuid
    `;

    // SUM over zero rows is NULL: a pair with no charges yet owes nothing.
    return Number(rows[0]?.balancePaise ?? 0);
};

const loadCounterparties = async (auth: AccessClaims): Promise<Counterparty[]> => {
    const isOperator = auth.role === UserRole.OPERATOR_ADMIN;
    const operatorOrgId = isOperator ? auth.orgId : null;
    const carrierOrgId = isOperator ? null : auth.orgId;

    // Every pair with at least one appointment, so a carrier with nothing owed still shows 0.
    return prisma.$queryRaw<Counterparty[]>`
        SELECT DISTINCT f.organization_id AS "operatorOrgId",
               op.name AS "operatorName",
               a.carrier_org_id AS "carrierOrgId",
               c.name AS "carrierName"
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          JOIN organizations op ON op.id = f.organization_id
          JOIN organizations c ON c.id = a.carrier_org_id
         WHERE (${operatorOrgId}::uuid IS NULL OR f.organization_id = ${operatorOrgId}::uuid)
           AND (${carrierOrgId}::uuid IS NULL OR a.carrier_org_id = ${carrierOrgId}::uuid)
         ORDER BY op.name, c.name, f.organization_id, a.carrier_org_id
    `;
};

const parseCachedPaise = (raw: string | null): number | null => {
    if (raw === null || !PAISE_PATTERN.test(raw)) {
        return null;
    }

    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
};

const readCachedBalances = async (keys: string[]): Promise<CachedBalances> => {
    try {
        const raw = await redis.mget(...keys);
        return { outcome: 'read', values: raw.map(parseCachedPaise) };
    } catch (error) {
        logger.warn({ err: error }, 'Balance cache unreachable; summing in PostgreSQL');
        return { outcome: 'unavailable' };
    }
};

/** Net CARRIER_RECEIVABLE per pair. Pairs without a single line are absent from the map. */
const sumBalances = async (pairs: Counterparty[]): Promise<Map<string, number>> => {
    const sums = new Map<string, number>();

    if (pairs.length === 0) {
        return sums;
    }

    const operatorIds = pairs.map((pair) => pair.operatorOrgId);
    const carrierIds = pairs.map((pair) => pair.carrierOrgId);

    // Balances are never stored (3NF): debits raise what the carrier owes, credits lower it.
    const rows = await prisma.$queryRaw<PairSum[]>`
        SELECT f.organization_id AS "operatorOrgId",
               a.carrier_org_id AS "carrierOrgId",
               SUM(CASE le.direction WHEN 'DEBIT' THEN le.amount_paise ELSE -le.amount_paise END)::bigint
                   AS "balancePaise"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE le.account = 'CARRIER_RECEIVABLE'
           AND (f.organization_id, a.carrier_org_id) IN (
               SELECT * FROM unnest(${operatorIds}::uuid[], ${carrierIds}::uuid[])
           )
         GROUP BY f.organization_id, a.carrier_org_id
    `;

    for (const row of rows) {
        sums.set(balanceKey(row.operatorOrgId, row.carrierOrgId), Number(row.balancePaise));
    }

    return sums;
};

const writeCachedBalances = async (entries: Map<string, number>): Promise<void> => {
    if (entries.size === 0) {
        return;
    }

    const pipeline = redis.pipeline();

    for (const [key, balancePaise] of entries) {
        pipeline.set(key, String(balancePaise), 'EX', BALANCE_TTL_SECONDS);
    }

    try {
        await pipeline.exec();
    } catch (error) {
        logger.warn({ err: error }, 'Balance cache write failed');
    }
};

/**
 * One row per counterparty: operators see each carrier, carriers see each operator. Cache-aside
 * on `bal:{operatorOrgId}:{carrierOrgId}` (300 s); while Redis is down PostgreSQL answers alone.
 */
export const listBalances = async (auth: AccessClaims): Promise<BalanceList> => {
    if (auth.orgId === null) {
        return { items: [] };
    }

    const pairs = await loadCounterparties(auth);

    if (pairs.length === 0) {
        return { items: [] };
    }

    const keys = pairs.map((pair) => balanceKey(pair.operatorOrgId, pair.carrierOrgId));
    const cached = await readCachedBalances(keys);
    const hits: (number | null)[] =
        cached.outcome === 'read' ? cached.values : keys.map(() => null);

    const missing = pairs.filter((_pair, index) => (hits[index] ?? null) === null);
    const computed = await sumBalances(missing);
    const fresh = new Map<string, number>();

    for (const pair of missing) {
        const key = balanceKey(pair.operatorOrgId, pair.carrierOrgId);
        fresh.set(key, computed.get(key) ?? 0);
    }

    // Skipped while Redis is unreachable. A read that raced a journal commit can re-cache the
    // old sum; the TTL bounds that window.
    if (cached.outcome === 'read') {
        await writeCachedBalances(fresh);
    }

    const items: Balance[] = pairs.map((pair, index) => {
        const key = balanceKey(pair.operatorOrgId, pair.carrierOrgId);
        return { ...pair, balancePaise: hits[index] ?? fresh.get(key) ?? 0 };
    });

    return { items };
};

const missingCarrierFilter = (): AppError => {
    const message = 'Choose a carrier to see its ledger';
    const issue = { location: 'query', path: 'carrierOrgId', code: 'invalid_type', message };

    return new AppError('VALIDATION_FAILED', 'Invalid request input', 400, { issues: [issue] });
};

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

const resolveLedgerScope = async (
    auth: AccessClaims,
    carrierOrgId: string | undefined,
): Promise<LedgerScope> => {
    if (auth.orgId === null) {
        throw new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
    }

    // Carriers read their own lines at every operator; any other carrier id looks missing.
    if (auth.role === UserRole.CARRIER_DISPATCHER) {
        if (carrierOrgId !== undefined && carrierOrgId !== auth.orgId) {
            throw notFound();
        }

        return { operatorOrgId: null, carrierOrgId: auth.orgId };
    }

    if (carrierOrgId === undefined) {
        throw missingCarrierFilter();
    }

    const carrier = await prisma.organization.findUnique({
        where: { id: carrierOrgId },
        select: { type: true },
    });

    if (carrier === null || carrier.type !== OrgType.CARRIER) {
        throw notFound();
    }

    return { operatorOrgId: auth.orgId, carrierOrgId };
};

/** Ledger lines newest first (keyset on the UUIDv7 line id); `from`/`to` are facility-local. */
export const listLedger = async (auth: AccessClaims, query: LedgerQuery): Promise<LedgerPage> => {
    const scope = await resolveLedgerScope(auth, query.carrierOrgId);
    const from = query.from ?? null;
    const to = query.to ?? null;
    const cursor = query.cursor ?? null;

    const rows = await prisma.$queryRaw<LedgerRow[]>`
        SELECT le.id,
               le.event_id AS "eventId",
               e.event_type::text AS "eventType",
               e.occurred_at AS "occurredAt",
               a.id AS "appointmentId",
               a.load_reference AS "loadReference",
               f.name AS "facilityName",
               le.account::text AS account,
               le.direction::text AS direction,
               le.amount_paise AS "amountPaise"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE a.carrier_org_id = ${scope.carrierOrgId}::uuid
           AND (${scope.operatorOrgId}::uuid IS NULL OR f.organization_id = ${scope.operatorOrgId}::uuid)
           AND (${from}::date IS NULL OR (e.occurred_at AT TIME ZONE f.timezone)::date >= ${from}::date)
           AND (${to}::date IS NULL OR (e.occurred_at AT TIME ZONE f.timezone)::date <= ${to}::date)
           AND (${cursor}::uuid IS NULL OR le.id < ${cursor}::uuid)
         ORDER BY le.id DESC
         LIMIT ${query.limit + 1}::int
    `;

    // One extra row reveals whether another page exists without a COUNT query.
    const page = rows.slice(0, query.limit);
    const lastRow = page.at(-1);
    const hasMore = rows.length > query.limit;

    const items: LedgerEntry[] = page.map((row) => ({
        ...row,
        occurredAt: row.occurredAt.toISOString(),
    }));

    return { items, nextCursor: hasMore && lastRow !== undefined ? lastRow.id : null };
};
