import type {
    AppointmentEventType,
    DoorType,
    EntryDirection,
    PaymentMethod,
    PaymentStatus,
} from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import type { ChargeKind } from './pdf-text.js';
import type { ReceiptInput, ReceiptItem } from './receipt.pdf.js';

/** A settlement payment joined with its anchor appointment and its capture event. */
export interface ReceiptSource {
    paymentId: string;
    amountPaise: number;
    status: PaymentStatus;
    method: PaymentMethod | null;
    gatewayPaymentId: string | null;
    capturedAt: Date | null;
    captureEventId: string | null;
    captureEventAt: Date | null;
    appointmentId: string;
    operatorOrgId: string;
    operatorName: string;
    carrierOrgId: string;
    carrierName: string;
    facilityName: string;
    timezone: string;
    freeMinutes: number;
    loadReference: string;
    doorCode: string;
    doorType: DoorType;
    startsAt: Date;
    endsAt: Date;
    dwellMinutes: number | null;
}

/** One CARRIER_RECEIVABLE line of the pair, oldest first. */
export interface ReceivableLine {
    eventType: AppointmentEventType;
    direction: EntryDirection;
    amountPaise: number;
    loadReference: string;
}

export const loadReceiptSource = async (paymentId: string): Promise<ReceiptSource | null> => {
    // Dwell is printed only for a truck that both checked in and departed (rules 8.1 / 8.2).
    const rows = await prisma.$queryRaw<ReceiptSource[]>`
        SELECT p.id AS "paymentId",
               p.amount_paise AS "amountPaise",
               p.status::text AS status,
               p.method::text AS method,
               p.gateway_payment_id AS "gatewayPaymentId",
               p.captured_at AS "capturedAt",
               cap.id AS "captureEventId",
               cap.occurred_at AS "captureEventAt",
               a.id AS "appointmentId",
               f.organization_id AS "operatorOrgId",
               op.name AS "operatorName",
               a.carrier_org_id AS "carrierOrgId",
               c.name AS "carrierName",
               f.name AS "facilityName",
               f.timezone,
               f.free_minutes AS "freeMinutes",
               a.load_reference AS "loadReference",
               d.code AS "doorCode",
               d.door_type::text AS "doorType",
               a.starts_at AS "startsAt",
               a.ends_at AS "endsAt",
               CASE WHEN ci.occurred_at IS NULL OR done.occurred_at IS NULL THEN NULL
                    ELSE GREATEST(0, floor(extract(epoch FROM
                        done.occurred_at - GREATEST(ci.occurred_at, a.starts_at)) / 60))::int
               END AS "dwellMinutes"
          FROM payments p
          JOIN appointments a ON a.id = p.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          JOIN organizations op ON op.id = f.organization_id
          JOIN organizations c ON c.id = a.carrier_org_id
          LEFT JOIN appointment_events cap ON cap.payment_id = p.id
          LEFT JOIN appointment_events ci
                 ON ci.appointment_id = a.id AND ci.event_type = 'CHECKED_IN'
          LEFT JOIN appointment_events done
                 ON done.appointment_id = a.id AND done.event_type = 'COMPLETED'
         WHERE p.id = ${paymentId}::uuid
    `;

    return rows[0] ?? null;
};

/**
 * The pair's receivable lines written strictly before the capture event (same ordering the
 * ledger uses), so charges that land after the payment never appear on its receipt.
 */
export const loadReceivableLines = async (
    source: ReceiptSource,
    captureEventId: string,
    captureEventAt: Date,
): Promise<ReceivableLine[]> => {
    return prisma.$queryRaw<ReceivableLine[]>`
        SELECT e.event_type::text AS "eventType",
               le.direction::text AS direction,
               le.amount_paise AS "amountPaise",
               a.load_reference AS "loadReference"
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE le.account = 'CARRIER_RECEIVABLE'
           AND f.organization_id = ${source.operatorOrgId}::uuid
           AND a.carrier_org_id = ${source.carrierOrgId}::uuid
           AND (e.occurred_at, e.id) < (${captureEventAt}::timestamptz, ${captureEventId}::uuid)
         ORDER BY e.occurred_at, e.id, le.id
    `;
};

/** Debits raise what the carrier owes (a charge), credits lower it (detention, waiver, payment). */
export const signedPaise = (line: ReceivableLine): number => {
    return line.direction === 'DEBIT' ? line.amountPaise : -line.amountPaise;
};

export const chargeKindOf = (line: ReceivableLine): ChargeKind => {
    switch (line.eventType) {
        case 'COMPLETED':
            return line.direction === 'DEBIT' ? 'LUMPER' : 'DETENTION';
        case 'NO_SHOW':
            return 'NO_SHOW_FEE';
        case 'CANCELLED':
            return 'LATE_CANCEL_FEE';
        case 'FEE_WAIVED':
            return 'FEE_WAIVER';
        case 'PAYMENT_CAPTURED':
            return 'PAYMENT';
        default:
            throw new Error(`A ${line.eventType} event never posts a receivable line`);
    }
};

/**
 * What this payment settled: every line after the last point where the running balance was zero
 * or below (anchor appointment rule). Earlier lines were settled by earlier payments.
 */
export const receiptItemsSince = (lines: ReceivableLine[]): ReceiptItem[] => {
    let running = 0;
    let firstOpen = 0;

    for (const [index, line] of lines.entries()) {
        running += signedPaise(line);

        if (running <= 0) {
            firstOpen = index + 1;
        }
    }

    return lines.slice(firstOpen).map((line) => ({
        kind: chargeKindOf(line),
        description: `Load ${line.loadReference}`,
        amountPaise: signedPaise(line),
    }));
};

/** Issued at the capture time, so a re-render after a lost file produces identical bytes. */
export const buildReceiptInput = (source: ReceiptSource, lines: ReceivableLine[]): ReceiptInput => {
    const { method, gatewayPaymentId, capturedAt } = source;

    if (method === null || gatewayPaymentId === null || capturedAt === null) {
        throw new Error(`Payment ${source.paymentId} is not captured`);
    }

    return {
        receiptId: source.paymentId,
        issuedAt: capturedAt.toISOString(),
        facilityName: source.facilityName,
        timeZone: source.timezone,
        operatorName: source.operatorName,
        carrierName: source.carrierName,
        appointmentId: source.appointmentId,
        loadReference: source.loadReference,
        doorCode: source.doorCode,
        doorType: source.doorType,
        startsAt: source.startsAt.toISOString(),
        endsAt: source.endsAt.toISOString(),
        dwellMinutes: source.dwellMinutes,
        freeMinutes: source.freeMinutes,
        items: receiptItemsSince(lines),
        settlement: {
            method,
            gatewayPaymentId,
            capturedAt: capturedAt.toISOString(),
            amountPaise: source.amountPaise,
        },
    };
};
