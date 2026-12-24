import { env } from '../../config/env.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
    AppointmentEventType,
    OrgType,
    PaymentMethod,
    PaymentStatus,
    UserRole,
} from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { withTx, type LockRows, type Tx } from '../../infra/db/tx.js';
import { EMAIL_JOB_NAME } from '../../infra/mail/email.worker.js';
import type { MailMessage } from '../../infra/mail/mailer.js';
import { paymentGateway } from '../../infra/payment/payment-adapter.js';
import {
    emailJobId,
    paymentExpiryJobId,
    paymentReceiptEmailSource,
} from '../../infra/queue/job-ids.js';
import { ENQUEUE_TIMEOUT_MS, enqueue, getQueue } from '../../infra/queue/queues.js';
import { presignGetPdf } from '../../infra/storage/presign.js';
import { objectExists } from '../../infra/storage/s3-client.js';
import { AppError, resourceNotFound } from '../../shared/app-error.js';
import { newId } from '../../shared/ids.js';
import { createLogger } from '../../shared/logger.js';
import { withTimeout } from '../../shared/timeout.js';
import { receiptFilename, receiptObjectKey } from '../documents/document-keys.js';
import {
    queueReceipt,
    RECEIPT_LINK_TTL_SECONDS,
    requestReceipt,
} from '../documents/documents.service.js';
import { assertTenantAccess } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import { paymentCapturedJournal, postJournal } from '../ledger/journals.js';
import { invalidateBalance, sumPairBalance } from '../ledger/ledger.service.js';
import type { Checkout, Payment, PaymentCheckoutBody, PaymentPage } from './billing.validation.js';
import { queuePaymentWebhook } from './webhooks.service.js';

/** One (operator, carrier) relationship: balances, checkouts and receipts all live per pair. */
interface Pair {
    operatorOrgId: string;
    carrierOrgId: string;
}

interface OpenPayment {
    id: string;
    gatewayOrderId: string;
}

interface SavedPayment {
    paymentId: string;
    orderId: string;
    created: boolean;
}

interface PaymentRow {
    id: string;
    appointmentId: string;
    operatorOrgId: string;
    operatorName: string;
    carrierOrgId: string;
    carrierName: string;
    amountPaise: number;
    status: PaymentStatus;
    method: PaymentMethod | null;
    gatewayOrderId: string;
    gatewayPaymentId: string | null;
    createdAt: Date;
    capturedAt: Date | null;
}

interface ReceiptEmailContext {
    payeeName: string;
    amountPaise: number;
    method: PaymentMethod | null;
    gatewayPaymentId: string | null;
    capturedAt: Date | null;
    timezone: string;
    carrierOrgId: string;
}

export interface PageQuery {
    limit: number;
    cursor?: string;
}

export interface CheckoutResult {
    checkout: Checkout;
    created: boolean;
}

export interface PaymentExpiryJobData {
    paymentId: string;
}

/** The fields of a Razorpay payment entity that a capture acts on. */
export interface GatewayCapture {
    orderId: string;
    gatewayPaymentId: string;
    amountPaise: number;
    currency: string;
    method: string;
}

export interface CaptureTarget {
    paymentId: string;
    status: PaymentStatus;
    amountPaise: number;
    appointmentId: string;
    operatorOrgId: string;
    carrierOrgId: string;
}

export type CaptureResult =
    | { outcome: 'captured'; target: CaptureTarget }
    | { outcome: 'duplicate' | 'ignored' | 'mismatch' };

export type ReceiptDownload = { ready: true; url: string; expiresIn: number } | { ready: false };

export type OrderKind = 'settlement' | 'subscription';

export const PAYMENT_EXPIRY_JOB = 'payment-expiry';
export const PAYMENT_EXPIRY_MINUTES = 30;

const PAYMENT_EXPIRY_MS = PAYMENT_EXPIRY_MINUTES * 60_000;
const STALE_PAYMENT_BATCH_SIZE = 100;

const logger = createLogger('payments');

// Operator and carrier derive through the anchor appointment (3NF): payments store neither.
const PAYMENT_SELECT = Prisma.sql`
    SELECT p.id,
           p.appointment_id AS "appointmentId",
           f.organization_id AS "operatorOrgId",
           op.name AS "operatorName",
           a.carrier_org_id AS "carrierOrgId",
           c.name AS "carrierName",
           p.amount_paise AS "amountPaise",
           p.status::text AS status,
           p.method::text AS method,
           p.gateway_order_id AS "gatewayOrderId",
           p.gateway_payment_id AS "gatewayPaymentId",
           p.created_at AS "createdAt",
           p.captured_at AS "capturedAt"
      FROM payments p
      JOIN appointments a ON a.id = p.appointment_id
      JOIN dock_doors d ON d.id = a.dock_door_id
      JOIN facilities f ON f.id = d.facility_id
      JOIN organizations op ON op.id = f.organization_id
      JOIN organizations c ON c.id = a.carrier_org_id
`;

const dependencyUnavailable = (error: unknown, what: string): AppError => {
    logger.warn({ err: error }, `${what} unavailable`);
    return new AppError('DEPENDENCY_UNAVAILABLE', `${what} is temporarily unavailable`, 503);
};

const appUrl = (path: string): string => new URL(path, env.APP_ORIGIN).toString();

const toPayment = (row: PaymentRow): Payment => {
    return {
        id: row.id,
        appointmentId: row.appointmentId,
        operatorOrgId: row.operatorOrgId,
        operatorName: row.operatorName,
        carrierOrgId: row.carrierOrgId,
        carrierName: row.carrierName,
        amountPaise: row.amountPaise,
        status: row.status,
        method: row.method,
        gatewayOrderId: row.gatewayOrderId,
        gatewayPaymentId: row.gatewayPaymentId,
        createdAt: row.createdAt.toISOString(),
        capturedAt: row.capturedAt === null ? null : row.capturedAt.toISOString(),
    };
};

const findPaymentRow = async (paymentId: string): Promise<PaymentRow | null> => {
    const rows = await prisma.$queryRaw<PaymentRow[]>`
        ${PAYMENT_SELECT}
         WHERE p.id = ${paymentId}::uuid
    `;

    return rows[0] ?? null;
};

/** Settlement payments newest first: operators see what they received, carriers what they paid. */
export const listPayments = async (auth: AccessClaims, query: PageQuery): Promise<PaymentPage> => {
    if (auth.orgId === null) {
        throw new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
    }

    const isOperator = auth.role === UserRole.OPERATOR_ADMIN;
    const operatorOrgId = isOperator ? auth.orgId : null;
    const carrierOrgId = isOperator ? null : auth.orgId;
    const cursor = query.cursor ?? null;

    const rows = await prisma.$queryRaw<PaymentRow[]>`
        ${PAYMENT_SELECT}
         WHERE (${operatorOrgId}::uuid IS NULL OR f.organization_id = ${operatorOrgId}::uuid)
           AND (${carrierOrgId}::uuid IS NULL OR a.carrier_org_id = ${carrierOrgId}::uuid)
           AND (${cursor}::uuid IS NULL OR p.id < ${cursor}::uuid)
         ORDER BY p.id DESC
         LIMIT ${query.limit + 1}::int
    `;

    // One extra row reveals whether another page exists without a COUNT query.
    const page = rows.slice(0, query.limit);
    const lastRow = page.at(-1);
    const hasMore = rows.length > query.limit;

    return {
        items: page.map(toPayment),
        nextCursor: hasMore && lastRow !== undefined ? lastRow.id : null,
    };
};

const assertOperatorExists = async (operatorOrgId: string): Promise<void> => {
    const operator = await prisma.organization.findUnique({
        where: { id: operatorOrgId },
        select: { type: true },
    });

    if (operator === null || operator.type !== OrgType.OPERATOR) {
        throw resourceNotFound();
    }
};

const assertSomethingDue = (balancePaise: number): void => {
    // Zero or a credit (negative) balance: the carrier owes nothing, so there is nothing to pay.
    if (balancePaise <= 0) {
        throw new AppError('NOTHING_DUE', 'Nothing is owed to this operator', 409, {
            balancePaise,
        });
    }
};

/** An order younger than the expiry window for exactly this amount can simply be paid again. */
const findReusablePayment = async (
    client: Tx,
    pair: Pair,
    amountPaise: number,
): Promise<OpenPayment | null> => {
    const rows = await client.$queryRaw<OpenPayment[]>`
        SELECT p.id, p.gateway_order_id AS "gatewayOrderId"
          FROM payments p
          JOIN appointments a ON a.id = p.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE p.status = 'CREATED'
           AND p.amount_paise = ${amountPaise}::int
           AND p.created_at > now() - ${PAYMENT_EXPIRY_MINUTES}::int * interval '1 minute'
           AND f.organization_id = ${pair.operatorOrgId}::uuid
           AND a.carrier_org_id = ${pair.carrierOrgId}::uuid
         ORDER BY p.id DESC
         LIMIT 1
    `;

    return rows[0] ?? null;
};

/** Anchor rule: the newest appointment that put a charge (a receivable debit) on this pair. */
const findAnchorAppointment = async (tx: Tx, pair: Pair): Promise<string> => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT a.id
          FROM ledger_entries le
          JOIN appointment_events e ON e.id = le.event_id
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE le.account = 'CARRIER_RECEIVABLE'
           AND le.direction = 'DEBIT'
           AND f.organization_id = ${pair.operatorOrgId}::uuid
           AND a.carrier_org_id = ${pair.carrierOrgId}::uuid
         ORDER BY e.occurred_at DESC, e.id DESC
         LIMIT 1
    `;
    const anchor = rows[0];

    // A positive balance needs at least one debit, so this only fires on corrupted data.
    if (anchor === undefined) {
        throw new Error(`No charge found for operator ${pair.operatorOrgId}`);
    }

    return anchor.id;
};

/** Older open checkouts of this pair can no longer be reused once the amount moved on. */
const expireOpenPayments = async (tx: Tx, pair: Pair): Promise<void> => {
    await tx.$executeRaw`
        UPDATE payments p
           SET status = 'EXPIRED'
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE p.appointment_id = a.id
           AND p.status = 'CREATED'
           AND f.organization_id = ${pair.operatorOrgId}::uuid
           AND a.carrier_org_id = ${pair.carrierOrgId}::uuid
    `;
};

const savePayment = async (
    tx: Tx,
    lock: LockRows,
    pair: Pair,
    amountPaise: number,
    paymentId: string,
    orderId: string,
): Promise<SavedPayment> => {
    // Lock the carrier's organizations row: every checkout and capture for it queues here.
    await lock('organizations', [pair.carrierOrgId]);

    const currentPaise = await sumPairBalance(tx, pair.operatorOrgId, pair.carrierOrgId);
    assertSomethingDue(currentPaise);

    if (currentPaise !== amountPaise) {
        const message = 'The balance changed during checkout; start the checkout again';
        throw new AppError('BALANCE_CHANGED', message, 409, { balancePaise: currentPaise });
    }

    // A concurrent checkout with another key may have saved an order for this amount first.
    const open = await findReusablePayment(tx, pair, amountPaise);

    if (open !== null) {
        return { paymentId: open.id, orderId: open.gatewayOrderId, created: false };
    }

    await expireOpenPayments(tx, pair);
    const appointmentId = await findAnchorAppointment(tx, pair);

    await tx.payment.create({
        data: { id: paymentId, appointmentId, amountPaise, gatewayOrderId: orderId },
    });

    return { paymentId, orderId, created: true };
};

/** Best effort: reuse is time-bounded in SQL, so a lost timer never blocks a later checkout. */
export const schedulePaymentExpiry = async (paymentId: string): Promise<void> => {
    const data: PaymentExpiryJobData = { paymentId };

    try {
        await enqueue('billing-timers', PAYMENT_EXPIRY_JOB, data, {
            jobId: paymentExpiryJobId(paymentId),
            delay: PAYMENT_EXPIRY_MS,
        });
    } catch (error) {
        logger.warn({ err: error, paymentId }, 'Payment expiry timer not queued after commit');
    }
};

const toCheckout = (paymentId: string, orderId: string, amountPaise: number): Checkout => {
    return { paymentId, orderId, amountPaise, keyId: env.RAZORPAY_KEY_ID };
};

/**
 * Full open balance only, computed on the server. 200 reuses an open order for the same amount,
 * 201 creates one. Only the signed webhook ever marks the payment captured.
 */
export const createCheckout = async (
    carrierOrgId: string,
    body: PaymentCheckoutBody,
): Promise<CheckoutResult> => {
    await assertOperatorExists(body.operatorOrgId);

    const pair: Pair = { operatorOrgId: body.operatorOrgId, carrierOrgId };
    const balancePaise = await sumPairBalance(prisma, pair.operatorOrgId, pair.carrierOrgId);
    assertSomethingDue(balancePaise);

    // Checked before calling the gateway, so a repeated click never creates an unused order.
    const open = await findReusablePayment(prisma, pair, balancePaise);

    if (open !== null) {
        return { checkout: toCheckout(open.id, open.gatewayOrderId, balancePaise), created: false };
    }

    // The network call happens before any lock: a slow gateway must never hold a row lock.
    const paymentId = newId();
    const order = await paymentGateway.createOrder({
        amountPaise: balancePaise,
        receipt: paymentId,
    });

    const saved = await withTx((tx, lock) => {
        return savePayment(tx, lock, pair, balancePaise, paymentId, order.orderId);
    });

    if (saved.created) {
        await schedulePaymentExpiry(saved.paymentId);
    } else {
        logger.info({ orderId: order.orderId }, 'Concurrent checkout reused an open order');
    }

    return {
        checkout: toCheckout(saved.paymentId, saved.orderId, balancePaise),
        created: saved.created,
    };
};

/**
 * The +30 min timer. Locks only the payment row; capture locks carrier org then payment, so the
 * two serialize on this row and can never wait on each other in a cycle.
 */
export const expirePayment = async (paymentId: string): Promise<boolean> => {
    return withTx(async (tx, lock) => {
        const locked = await lock('payments', [paymentId]);

        if (locked.length === 0) {
            return false;
        }

        // Guarded: a capture that committed first leaves no CREATED row to expire.
        const changed = await tx.$executeRaw`
            UPDATE payments SET status = 'EXPIRED'
             WHERE id = ${paymentId}::uuid AND status = 'CREATED'
        `;

        return changed > 0;
    });
};

/** Safety net for expiry timers lost with Redis: expires abandoned checkouts, oldest first. */
export const expireStalePayments = async (): Promise<number> => {
    const stale = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id
          FROM payments
         WHERE status = 'CREATED'
           AND created_at <= now() - ${PAYMENT_EXPIRY_MINUTES}::int * interval '1 minute'
         ORDER BY created_at, id
         LIMIT ${STALE_PAYMENT_BATCH_SIZE}::int
    `;
    let expired = 0;

    for (const payment of stale) {
        if (await expirePayment(payment.id)) {
            expired += 1;
        }
    }

    return expired;
};

export const toPaymentMethod = (gatewayMethod: string): PaymentMethod => {
    switch (gatewayMethod) {
        case 'upi':
            return PaymentMethod.UPI;
        case 'card':
            return PaymentMethod.CARD;
        default:
            return PaymentMethod.OTHER;
    }
};

/** Settlement orders hang off an appointment, Pro orders off a subscription; null = not ours. */
export const findOrderKind = async (orderId: string): Promise<OrderKind | null> => {
    const payment = await prisma.payment.findUnique({
        where: { gatewayOrderId: orderId },
        select: { subscriptionId: true },
    });

    if (payment === null) {
        return null;
    }

    return payment.subscriptionId !== null ? 'subscription' : 'settlement';
};

const findCaptureTarget = async (orderId: string): Promise<CaptureTarget | null> => {
    const rows = await prisma.$queryRaw<CaptureTarget[]>`
        SELECT p.id AS "paymentId",
               p.status::text AS status,
               p.amount_paise AS "amountPaise",
               p.appointment_id AS "appointmentId",
               f.organization_id AS "operatorOrgId",
               a.carrier_org_id AS "carrierOrgId"
          FROM payments p
          JOIN appointments a ON a.id = p.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE p.gateway_order_id = ${orderId}
    `;

    return rows[0] ?? null;
};

/** CREATED or EXPIRED becomes CAPTURED exactly once; returns false if a duplicate got there first. */
const recordCapture = async (target: CaptureTarget, capture: GatewayCapture): Promise<boolean> => {
    return withTx(async (tx, lock) => {
        await lock('organizations', [target.carrierOrgId]);
        await lock('payments', [target.paymentId]);

        // captured_at is the database transaction time: immune to gateway clock skew, and equal
        // to the capture event's occurred_at, so a payment never lands in a closed month.
        const changed = await tx.$executeRaw`
            UPDATE payments
               SET status = 'CAPTURED',
                   method = ${toPaymentMethod(capture.method)}::payment_method,
                   gateway_payment_id = ${capture.gatewayPaymentId},
                   captured_at = now()
             WHERE id = ${target.paymentId}::uuid
               AND status IN ('CREATED', 'EXPIRED')
        `;

        if (changed === 0) {
            return false;
        }

        const event = await tx.appointmentEvent.create({
            data: {
                id: newId(),
                appointmentId: target.appointmentId,
                eventType: AppointmentEventType.PAYMENT_CAPTURED,
                paymentId: target.paymentId,
            },
            select: { id: true },
        });
        await postJournal(tx, event.id, paymentCapturedJournal(target.amountPaise));

        return true;
    });
};

/**
 * Called only after the signature check. Duplicates, unknown orders and mismatched amounts are
 * acknowledged without posting anything; a late capture after expiry still posts (carrier credit).
 */
export const capturePayment = async (capture: GatewayCapture): Promise<CaptureResult> => {
    const target = await findCaptureTarget(capture.orderId);

    if (target === null) {
        logger.warn({ orderId: capture.orderId }, 'Capture for an unknown settlement order');
        return { outcome: 'ignored' };
    }

    if (target.status === PaymentStatus.CAPTURED) {
        return { outcome: 'duplicate' };
    }

    if (capture.amountPaise !== target.amountPaise || capture.currency !== 'INR') {
        const details = { paymentId: target.paymentId, amount: capture.amountPaise };
        logger.error({ ...details, currency: capture.currency }, 'Capture amount mismatch');
        return { outcome: 'mismatch' };
    }

    const captured = await recordCapture(target, capture);

    return captured ? { outcome: 'captured', target } : { outcome: 'duplicate' };
};

const bestEffort = async (
    label: string,
    paymentId: string,
    work: () => Promise<void>,
): Promise<void> => {
    try {
        await work();
    } catch (error) {
        logger.warn({ err: error, paymentId }, `${label} failed after commit`);
    }
};

export const cancelPaymentExpiryTimer = async (paymentId: string): Promise<void> => {
    const queue = getQueue('billing-timers');
    const job = await withTimeout(
        queue.getJob(paymentExpiryJobId(paymentId)),
        ENQUEUE_TIMEOUT_MS,
        'find payment expiry job',
    );

    if (job !== undefined) {
        await withTimeout(job.remove(), ENQUEUE_TIMEOUT_MS, 'remove payment expiry job');
    }
};

const loadReceiptEmailContext = async (paymentId: string): Promise<ReceiptEmailContext | null> => {
    const rows = await prisma.$queryRaw<ReceiptEmailContext[]>`
        SELECT op.name AS "payeeName",
               p.amount_paise AS "amountPaise",
               p.method::text AS method,
               p.gateway_payment_id AS "gatewayPaymentId",
               p.captured_at AS "capturedAt",
               f.timezone,
               a.carrier_org_id AS "carrierOrgId"
          FROM payments p
          JOIN appointments a ON a.id = p.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          JOIN organizations op ON op.id = f.organization_id
         WHERE p.id = ${paymentId}::uuid
    `;

    return rows[0] ?? null;
};

/** Link-only email to the carrier's verified dispatchers; ids dedupe a replayed capture. */
const queueReceiptEmails = async (paymentId: string): Promise<void> => {
    const context = await loadReceiptEmailContext(paymentId);

    if (context === null) {
        return;
    }

    const { method, gatewayPaymentId, capturedAt } = context;

    if (method === null || gatewayPaymentId === null || capturedAt === null) {
        return;
    }

    const recipients = await prisma.user.findMany({
        where: {
            organizationId: context.carrierOrgId,
            role: UserRole.CARRIER_DISPATCHER,
            emailVerifiedAt: { not: null },
        },
        orderBy: { id: 'asc' },
        select: { id: true, email: true },
    });

    for (const recipient of recipients) {
        const message: MailMessage = {
            template: 'payment-receipt',
            to: recipient.email,
            data: {
                payeeName: context.payeeName,
                amountPaise: context.amountPaise,
                method,
                gatewayPaymentId,
                capturedAt: capturedAt.toISOString(),
                timeZone: context.timezone,
                paymentUrl: appUrl(`/carrier/payments?payment=${paymentId}`),
            },
        };
        const jobId = emailJobId(paymentReceiptEmailSource(paymentId), recipient.id);

        await enqueue('emails', EMAIL_JOB_NAME, message, { jobId });
    }
};

/**
 * Runs only when this delivery actually captured the payment (never for a duplicate), in the
 * post-commit order: cache delete, then jobs. A failure here never undoes the capture.
 */
export const runCaptureSideEffects = async (target: CaptureTarget): Promise<void> => {
    await invalidateBalance(target.operatorOrgId, target.carrierOrgId);
    await bestEffort('Payment expiry timer removal', target.paymentId, () => {
        return cancelPaymentExpiryTimer(target.paymentId);
    });
    await queueReceipt(target.paymentId);
    await bestEffort('Receipt emails', target.paymentId, () => {
        return queueReceiptEmails(target.paymentId);
    });
    await queuePaymentWebhook(target.paymentId);
};

/** 200 with a short-lived link when the receipt is stored, otherwise 202 and a re-queue. */
export const getReceiptDownload = async (
    auth: AccessClaims,
    paymentId: string,
): Promise<ReceiptDownload> => {
    const row = await findPaymentRow(paymentId);

    if (row === null) {
        throw resourceNotFound();
    }

    // Another tenant's payment answers 404 like a missing one, so ids never leak.
    assertTenantAccess(auth, [row.operatorOrgId, row.carrierOrgId], 'read');

    if (row.status !== PaymentStatus.CAPTURED) {
        const message = `The payment is ${row.status}, so it has no receipt yet`;
        throw new AppError('INVALID_STATE', message, 409, { status: row.status });
    }

    const key = receiptObjectKey(row.id);
    let stored: boolean;

    try {
        stored = await objectExists(key);
    } catch (error) {
        throw dependencyUnavailable(error, 'Document storage');
    }

    if (stored) {
        const link = await presignGetPdf(key, receiptFilename(row.id), RECEIPT_LINK_TTL_SECONDS);
        return { ready: true, url: link.url, expiresIn: RECEIPT_LINK_TTL_SECONDS };
    }

    try {
        await requestReceipt(row.id);
    } catch (error) {
        throw dependencyUnavailable(error, 'Document queue');
    }

    return { ready: false };
};
