import { TZDate } from '@date-fns/tz';

import { prisma } from '../../infra/db/prisma-client.js';
import { localDateOf } from '../../shared/facility-time.js';
import { chargeKindOf, signedPaise, type ReceivableLine } from './receipt-source.js';
import type { StatementInput, StatementLine, StatementRecipient } from './statement.pdf.js';

/** Billing months are India-time months, the same zone the monthly schedule runs in. */
export const STATEMENT_TIME_ZONE = 'Asia/Kolkata';

export interface MonthBounds {
    startsAt: Date;
    endsAt: Date;
}

export interface StatementPair {
    operatorOrgId: string;
    carrierOrgId: string;
}

interface StatementLineRow extends ReceivableLine {
    occurredAt: Date;
    facilityName: string;
    gatewayPaymentId: string | null;
}

interface BalanceRow {
    openingPaise: bigint;
    closingPaise: bigint;
}

interface PartyRow {
    operatorName: string | null;
    carrierName: string | null;
}

// A month index of 12 rolls over into January of the next year.
const monthStart = (year: number, monthIndex: number): Date => {
    const rolledYear = year + Math.floor(monthIndex / 12);
    const rolledMonth = monthIndex % 12;

    return new Date(+new TZDate(rolledYear, rolledMonth, 1, 0, 0, STATEMENT_TIME_ZONE));
};

/** [startsAt, endsAt) of a yyyy-mm month in India time, as UTC instants. */
export const monthBounds = (month: string): MonthBounds => {
    const year = Number(month.slice(0, 4));
    const monthIndex = Number(month.slice(5, 7)) - 1;

    return { startsAt: monthStart(year, monthIndex), endsAt: monthStart(year, monthIndex + 1) };
};

/** The India-time month before `now`: at 02:00 IST on 1 December that is "2026-11". */
export const previousMonth = (now: Date): string => {
    const today = localDateOf(now, STATEMENT_TIME_ZONE);
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));

    if (month === 1) {
        return `${year - 1}-12`;
    }

    return `${year}-${String(month - 1).padStart(2, '0')}`;
};

/**
 * Pairs of a Pro operator (on the database clock right now) and a carrier that had a receivable
 * line in the month, or still had an open balance when it began.
 */
export const findStatementPairs = async (month: string): Promise<StatementPair[]> => {
    const { startsAt, endsAt } = monthBounds(month);

    return prisma.$queryRaw<StatementPair[]>`
        SELECT f.organization_id AS "operatorOrgId",
               a.carrier_org_id AS "carrierOrgId"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE le.account = 'CARRIER_RECEIVABLE'
           AND e.occurred_at < ${endsAt}::timestamptz
           AND EXISTS (
                   SELECT 1
                     FROM subscriptions s
                    WHERE s.organization_id = f.organization_id
                      AND s.period_start <= now()
                      AND now() < s.period_end
               )
         GROUP BY f.organization_id, a.carrier_org_id
        HAVING bool_or(e.occurred_at >= ${startsAt}::timestamptz)
            OR coalesce(sum(CASE WHEN le.direction = 'DEBIT' THEN le.amount_paise
                                 ELSE -le.amount_paise END)
                        FILTER (WHERE e.occurred_at < ${startsAt}::timestamptz), 0) <> 0
         ORDER BY 1, 2
    `;
};

const loadLines = async (pair: StatementPair, bounds: MonthBounds): Promise<StatementLineRow[]> => {
    return prisma.$queryRaw<StatementLineRow[]>`
        SELECT e.event_type::text AS "eventType",
               le.direction::text AS direction,
               le.amount_paise AS "amountPaise",
               a.load_reference AS "loadReference",
               e.occurred_at AS "occurredAt",
               f.name AS "facilityName",
               p.gateway_payment_id AS "gatewayPaymentId"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          LEFT JOIN payments p ON p.id = e.payment_id
         WHERE le.account = 'CARRIER_RECEIVABLE'
           AND f.organization_id = ${pair.operatorOrgId}::uuid
           AND a.carrier_org_id = ${pair.carrierOrgId}::uuid
           AND e.occurred_at >= ${bounds.startsAt}::timestamptz
           AND e.occurred_at < ${bounds.endsAt}::timestamptz
         ORDER BY e.occurred_at, e.id, le.id
    `;
};

// Both balances come straight from SUM(), so the PDF's own reconcile check is a real test.
const loadBalances = async (pair: StatementPair, bounds: MonthBounds): Promise<BalanceRow> => {
    const rows = await prisma.$queryRaw<BalanceRow[]>`
        SELECT coalesce(sum(CASE WHEN le.direction = 'DEBIT' THEN le.amount_paise
                                 ELSE -le.amount_paise END)
                        FILTER (WHERE e.occurred_at < ${bounds.startsAt}::timestamptz), 0)::bigint
                   AS "openingPaise",
               coalesce(sum(CASE WHEN le.direction = 'DEBIT' THEN le.amount_paise
                                 ELSE -le.amount_paise END)
                        FILTER (WHERE e.occurred_at < ${bounds.endsAt}::timestamptz), 0)::bigint
                   AS "closingPaise"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE le.account = 'CARRIER_RECEIVABLE'
           AND f.organization_id = ${pair.operatorOrgId}::uuid
           AND a.carrier_org_id = ${pair.carrierOrgId}::uuid
    `;

    return rows[0] ?? { openingPaise: 0n, closingPaise: 0n };
};

const toStatementLine = (row: StatementLineRow): StatementLine => {
    return {
        occurredAt: row.occurredAt.toISOString(),
        reference: row.gatewayPaymentId ?? row.loadReference,
        kind: chargeKindOf(row),
        description: row.facilityName,
        deltaPaise: signedPaise(row),
    };
};

/** Null when either organization no longer exists. */
export const loadStatementInput = async (
    pair: StatementPair,
    month: string,
    recipient: StatementRecipient,
): Promise<StatementInput | null> => {
    const bounds = monthBounds(month);
    const parties = await prisma.$queryRaw<PartyRow[]>`
        SELECT (SELECT name FROM organizations WHERE id = ${pair.operatorOrgId}::uuid)
                   AS "operatorName",
               (SELECT name FROM organizations WHERE id = ${pair.carrierOrgId}::uuid)
                   AS "carrierName"
    `;
    const party = parties[0];

    if (party === undefined || party.operatorName === null || party.carrierName === null) {
        return null;
    }

    const balances = await loadBalances(pair, bounds);
    const lines = await loadLines(pair, bounds);

    return {
        recipient,
        operatorName: party.operatorName,
        carrierName: party.carrierName,
        month,
        timeZone: STATEMENT_TIME_ZONE,
        // The month end, not the render time, so a retried job uploads identical bytes.
        generatedAt: bounds.endsAt.toISOString(),
        openingBalancePaise: Number(balances.openingPaise),
        closingBalancePaise: Number(balances.closingPaise),
        lines: lines.map(toStatementLine),
    };
};
