import { env } from '../../config/env.js';
import { PaymentStatus, PlanCode, UserRole } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { withTx, type LockRows, type Tx } from '../../infra/db/tx.js';
import { EMAIL_JOB_NAME } from '../../infra/mail/email.worker.js';
import type { MailMessage } from '../../infra/mail/mailer.js';
import type { SubscriptionNotice } from '../../infra/mail/templates/subscription-notice.js';
import { paymentGateway } from '../../infra/payment/payment-adapter.js';
import {
    emailJobId,
    renewalReminderJobId,
    subscriptionExpiryJobId,
    subscriptionNoticeEmailSource,
} from '../../infra/queue/job-ids.js';
import { enqueue } from '../../infra/queue/queues.js';
import { resourceNotFound } from '../../shared/app-error.js';
import { newId } from '../../shared/ids.js';
import { createLogger } from '../../shared/logger.js';
import { invalidateAvailability } from '../facilities/availability.service.js';
import type { Checkout, Subscription } from './billing.validation.js';
import {
    FREE_LIMITS,
    FREE_PLAN_ACTIVE_DOOR_LIMIT,
    FREE_PLAN_FACILITY_LIMIT,
    invalidateEntitlements,
    PRO_LIMITS,
} from './entitlements.service.js';
import {
    cancelPaymentExpiryTimer,
    PAYMENT_EXPIRY_MINUTES,
    schedulePaymentExpiry,
    toPaymentMethod,
    type CheckoutResult,
    type GatewayCapture,
} from './payments.service.js';
import { findWebhookEndpointSummary } from './webhooks.service.js';

interface OpenCheckout {
    id: string;
    gatewayOrderId: string;
}

interface SavedCheckout {
    paymentId: string;
    orderId: string;
    created: boolean;
}

interface SubscriptionTarget {
    paymentId: string;
    status: PaymentStatus;
    amountPaise: number;
    subscriptionId: string;
    operatorOrgId: string;
}

interface PeriodRow {
    periodStart: Date;
    periodEnd: Date;
    isCurrent: boolean;
}

interface UsageRow {
    facilities: number;
    activeDoors: number;
}

/** One paid period plus what the timers need to re-check it against the database clock. */
interface PeriodCheck {
    operatorOrgId: string;
    periodEnd: Date | null;
    paidThrough: Date | null;
    hasEnded: boolean;
}

export interface ActivatedPeriod {
    paymentId: string;
    subscriptionId: string;
    operatorOrgId: string;
    periodStart: Date;
    periodEnd: Date;
}

export type SubscriptionCaptureResult =
    | { outcome: 'captured'; period: ActivatedPeriod }
    | { outcome: 'duplicate' | 'ignored' | 'mismatch' };

export interface SubscriptionJobData {
    subscriptionId: string;
}

export const PRO_PRICE_PAISE = 299_900;
export const PRO_PERIOD_DAYS = 30;
export const RENEWAL_REMINDER_DAYS = 3;
export const RENEWAL_REMINDER_JOB = 'renewal-reminder';
export const SUBSCRIPTION_EXPIRY_JOB = 'subscription-expiry';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOTICE_FALLBACK_TIME_ZONE = 'Asia/Kolkata';

const logger = createLogger('subscriptions');

const appUrl = (path: string): string => new URL(path, env.APP_ORIGIN).toString();

const toCheckout = (paymentId: string, orderId: string): Checkout => {
    return { paymentId, orderId, amountPaise: PRO_PRICE_PAISE, keyId: env.RAZORPAY_KEY_ID };
};

const findOpenProCheckout = async (
    client: Tx,
    operatorOrgId: string,
): Promise<OpenCheckout | null> => {
    const rows = await client.$queryRaw<OpenCheckout[]>`
        SELECT p.id, p.gateway_order_id AS "gatewayOrderId"
          FROM payments p
          JOIN subscriptions s ON s.id = p.subscription_id
         WHERE s.organization_id = ${operatorOrgId}::uuid
           AND p.status = 'CREATED'
           AND p.amount_paise = ${PRO_PRICE_PAISE}::int
           AND p.created_at > now() - ${PAYMENT_EXPIRY_MINUTES}::int * interval '1 minute'
         ORDER BY p.id DESC
         LIMIT 1
    `;

    return rows[0] ?? null;
};

const saveProCheckout = async (
    tx: Tx,
    lock: LockRows,
    operatorOrgId: string,
    paymentId: string,
    orderId: string,
): Promise<SavedCheckout> => {
    // Every Pro checkout and capture for this operator queues on its organizations row.
    await lock('organizations', [operatorOrgId]);

    // Another key may have saved an order while ours was being created at the gateway.
    const open = await findOpenProCheckout(tx, operatorOrgId);

    if (open !== null) {
        return { paymentId: open.id, orderId: open.gatewayOrderId, created: false };
    }

    await tx.$executeRaw`
        UPDATE payments p
           SET status = 'EXPIRED'
          FROM subscriptions s
         WHERE p.subscription_id = s.id
           AND s.organization_id = ${operatorOrgId}::uuid
           AND p.status = 'CREATED'
    `;

    // The period stays empty until the signed webhook says the money arrived.
    const subscription = await tx.subscription.create({
        data: { id: newId(), organizationId: operatorOrgId, plan: PlanCode.PRO },
        select: { id: true },
    });
    await tx.payment.create({
        data: {
            id: paymentId,
            subscriptionId: subscription.id,
            amountPaise: PRO_PRICE_PAISE,
            gatewayOrderId: orderId,
        },
    });

    return { paymentId, orderId, created: true };
};

/** 201 with a new order, or 200 with the open one when the admin clicks Upgrade again. */
export const createSubscriptionCheckout = async (
    operatorOrgId: string,
): Promise<CheckoutResult> => {
    const open = await findOpenProCheckout(prisma, operatorOrgId);

    if (open !== null) {
        return { checkout: toCheckout(open.id, open.gatewayOrderId), created: false };
    }

    // Gateway call before any lock, like the carrier checkout.
    const paymentId = newId();
    const order = await paymentGateway.createOrder({
        amountPaise: PRO_PRICE_PAISE,
        receipt: paymentId,
    });

    const saved = await withTx((tx, lock) => {
        return saveProCheckout(tx, lock, operatorOrgId, paymentId, order.orderId);
    });

    if (saved.created) {
        await schedulePaymentExpiry(saved.paymentId);
    }

    return { checkout: toCheckout(saved.paymentId, saved.orderId), created: saved.created };
};

const findSubscriptionTarget = async (orderId: string): Promise<SubscriptionTarget | null> => {
    const rows = await prisma.$queryRaw<SubscriptionTarget[]>`
        SELECT p.id AS "paymentId",
               p.status::text AS status,
               p.amount_paise AS "amountPaise",
               s.id AS "subscriptionId",
               s.organization_id AS "operatorOrgId"
          FROM payments p
          JOIN subscriptions s ON s.id = p.subscription_id
         WHERE p.gateway_order_id = ${orderId}
    `;

    return rows[0] ?? null;
};

/** CREATED or EXPIRED becomes CAPTURED once and the period is written in the same transaction. */
const recordSubscriptionCapture = async (
    target: SubscriptionTarget,
    capture: GatewayCapture,
): Promise<ActivatedPeriod | null> => {
    return withTx(async (tx, lock) => {
        await lock('organizations', [target.operatorOrgId]);
        await lock('payments', [target.paymentId]);
        await lock('subscriptions', [target.subscriptionId]);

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
            return null;
        }

        // Starts now, or where the latest paid period ends when paying early: never overlaps.
        const rows = await tx.$queryRaw<{ periodStart: Date; periodEnd: Date }[]>`
            WITH latest AS (
                SELECT max(period_end) AS paid_through
                  FROM subscriptions
                 WHERE organization_id = ${target.operatorOrgId}::uuid
            )
            UPDATE subscriptions s
               SET period_start = greatest(now(), latest.paid_through),
                   period_end = greatest(now(), latest.paid_through)
                                + ${PRO_PERIOD_DAYS}::int * interval '1 day'
              FROM latest
             WHERE s.id = ${target.subscriptionId}::uuid
            RETURNING s.period_start AS "periodStart", s.period_end AS "periodEnd"
        `;
        const period = rows[0];

        if (period === undefined) {
            throw new Error(`Subscription ${target.subscriptionId} disappeared during capture`);
        }

        return {
            paymentId: target.paymentId,
            subscriptionId: target.subscriptionId,
            operatorOrgId: target.operatorOrgId,
            periodStart: period.periodStart,
            periodEnd: period.periodEnd,
        };
    });
};

/** Same outcomes as a settlement capture; a late capture after expiry still activates Pro. */
export const captureSubscriptionPayment = async (
    capture: GatewayCapture,
): Promise<SubscriptionCaptureResult> => {
    const target = await findSubscriptionTarget(capture.orderId);

    if (target === null) {
        return { outcome: 'ignored' };
    }

    if (target.status === PaymentStatus.CAPTURED) {
        return { outcome: 'duplicate' };
    }

    if (capture.amountPaise !== target.amountPaise || capture.currency !== 'INR') {
        const details = { paymentId: target.paymentId, amount: capture.amountPaise };
        logger.error({ ...details, currency: capture.currency }, 'Pro capture amount mismatch');
        return { outcome: 'mismatch' };
    }

    const period = await recordSubscriptionCapture(target, capture);

    return period === null ? { outcome: 'duplicate' } : { outcome: 'captured', period };
};

const bestEffort = async (
    label: string,
    orgId: string,
    work: () => Promise<void>,
): Promise<void> => {
    try {
        await work();
    } catch (error) {
        logger.warn({ err: error, orgId }, `${label} failed after commit`);
    }
};

/** The booking horizon depends on the plan, so every cached grid of the operator is stale. */
const refreshPlanCaches = async (operatorOrgId: string): Promise<void> => {
    await invalidateEntitlements(operatorOrgId);

    const facilities = await prisma.facility.findMany({
        where: { organizationId: operatorOrgId },
        select: { id: true },
    });

    for (const facility of facilities) {
        await bestEffort('Availability cache refresh', operatorOrgId, () => {
            return invalidateAvailability(facility.id);
        });
    }
};

const queueNotice = async (
    notice: SubscriptionNotice,
    subscriptionId: string,
    operatorOrgId: string,
    periodEnd: Date,
): Promise<void> => {
    const organization = await prisma.organization.findUnique({
        where: { id: operatorOrgId },
        select: {
            name: true,
            facilities: { orderBy: { createdAt: 'asc' }, take: 1, select: { timezone: true } },
            users: {
                where: { role: UserRole.OPERATOR_ADMIN, emailVerifiedAt: { not: null } },
                orderBy: { id: 'asc' },
                select: { id: true, email: true },
            },
        },
    });

    if (organization === null) {
        return;
    }

    const timeZone = organization.facilities[0]?.timezone ?? NOTICE_FALLBACK_TIME_ZONE;

    for (const admin of organization.users) {
        const message: MailMessage = {
            template: 'subscription-notice',
            to: admin.email,
            data: {
                notice,
                organizationName: organization.name,
                periodEnd: periodEnd.toISOString(),
                timeZone,
                pricePaise: PRO_PRICE_PAISE,
                billingUrl: appUrl('/settings/billing'),
            },
        };
        const source = subscriptionNoticeEmailSource(notice, subscriptionId);

        await enqueue('emails', EMAIL_JOB_NAME, message, { jobId: emailJobId(source, admin.id) });
    }
};

const scheduleTimers = async (period: ActivatedPeriod): Promise<void> => {
    const data: SubscriptionJobData = { subscriptionId: period.subscriptionId };
    const endsInMs = period.periodEnd.getTime() - Date.now();
    const reminderInMs = endsInMs - RENEWAL_REMINDER_DAYS * DAY_MS;

    await enqueue('billing-timers', RENEWAL_REMINDER_JOB, data, {
        jobId: renewalReminderJobId(period.subscriptionId),
        delay: Math.max(0, reminderInMs),
    });
    await enqueue('billing-timers', SUBSCRIPTION_EXPIRY_JOB, data, {
        jobId: subscriptionExpiryJobId(period.subscriptionId),
        delay: Math.max(0, endsInMs),
    });
};

/**
 * Only after a real transition, in post-commit order: cache deletes, then jobs. Entitlements
 * also expire by TTL at the period end, so a lost timer never leaves Pro switched on.
 */
export const runSubscriptionCaptureSideEffects = async (period: ActivatedPeriod): Promise<void> => {
    const orgId = period.operatorOrgId;

    await refreshPlanCaches(orgId);
    await bestEffort('Pro checkout expiry removal', orgId, () => {
        return cancelPaymentExpiryTimer(period.paymentId);
    });
    await bestEffort('Pro timers', orgId, () => scheduleTimers(period));
    await bestEffort('Pro activation email', orgId, () => {
        return queueNotice('ACTIVATED', period.subscriptionId, orgId, period.periodEnd);
    });
};

const loadPeriodCheck = async (subscriptionId: string): Promise<PeriodCheck | null> => {
    const rows = await prisma.$queryRaw<PeriodCheck[]>`
        SELECT s.organization_id AS "operatorOrgId",
               s.period_end AS "periodEnd",
               (SELECT max(o.period_end)
                  FROM subscriptions o
                 WHERE o.organization_id = s.organization_id) AS "paidThrough",
               (s.period_end IS NOT NULL AND s.period_end <= now()) AS "hasEnded"
          FROM subscriptions s
         WHERE s.id = ${subscriptionId}::uuid
    `;

    return rows[0] ?? null;
};

const isRenewed = (check: PeriodCheck): boolean => {
    if (check.periodEnd === null || check.paidThrough === null) {
        return false;
    }

    return check.paidThrough.getTime() > check.periodEnd.getTime();
};

/** Three days before the end, unless the admin already paid for the next period. */
export const runRenewalReminder = async (data: SubscriptionJobData): Promise<string> => {
    const check = await loadPeriodCheck(data.subscriptionId);

    if (check === null || check.periodEnd === null) {
        return 'skipped: subscription has no paid period';
    }

    if (isRenewed(check) || check.hasEnded) {
        return 'skipped: already renewed or ended';
    }

    await queueNotice(
        'RENEWAL_REMINDER',
        data.subscriptionId,
        check.operatorOrgId,
        check.periodEnd,
    );
    return `renewal reminder queued for ${data.subscriptionId}`;
};

/**
 * Non-destructive downgrade: nothing is deleted. Facilities, doors, bookings and the saved
 * webhook URL stay; Free limits apply again because entitlements are rebuilt from the periods.
 */
export const runSubscriptionExpiry = async (data: SubscriptionJobData): Promise<string> => {
    const check = await loadPeriodCheck(data.subscriptionId);

    if (check === null || check.periodEnd === null) {
        return 'skipped: subscription has no paid period';
    }

    if (isRenewed(check)) {
        return 'skipped: a later paid period continues Pro';
    }

    // A timer can fire a moment early on clock drift; throwing lets the backoff try again.
    if (!check.hasEnded) {
        throw new Error(`Subscription ${data.subscriptionId} has not ended yet`);
    }

    await refreshPlanCaches(check.operatorOrgId);
    await queueNotice('EXPIRED', data.subscriptionId, check.operatorOrgId, check.periodEnd);

    return `downgraded ${check.operatorOrgId} to Free`;
};

const loadUsage = async (operatorOrgId: string): Promise<UsageRow> => {
    const rows = await prisma.$queryRaw<UsageRow[]>`
        SELECT (SELECT count(*)::int
                  FROM facilities
                 WHERE organization_id = ${operatorOrgId}::uuid) AS facilities,
               (SELECT count(*)::int
                  FROM dock_doors d
                  JOIN facilities f ON f.id = d.facility_id
                 WHERE f.organization_id = ${operatorOrgId}::uuid
                   AND d.is_active) AS "activeDoors"
    `;

    return rows[0] ?? { facilities: 0, activeDoors: 0 };
};

/** Plan view for the billing page, decided by the paid periods and the database clock. */
export const getSubscription = async (operatorOrgId: string): Promise<Subscription> => {
    const organization = await prisma.organization.findUnique({
        where: { id: operatorOrgId },
        select: { id: true },
    });

    if (organization === null) {
        throw resourceNotFound();
    }

    const periods = await prisma.$queryRaw<PeriodRow[]>`
        SELECT period_start AS "periodStart",
               period_end AS "periodEnd",
               (period_start <= now() AND now() < period_end) AS "isCurrent"
          FROM subscriptions
         WHERE organization_id = ${operatorOrgId}::uuid
           AND period_start IS NOT NULL
         ORDER BY period_end DESC
    `;
    const current = periods.find((period) => period.isCurrent) ?? null;
    const latest = periods[0] ?? null;
    const isPro = current !== null;
    const planLimits = isPro ? PRO_LIMITS : FREE_LIMITS;

    let status: Subscription['status'] = 'NONE';

    if (isPro) {
        status = 'ACTIVE';
    } else if (latest !== null) {
        status = 'EXPIRED';
    }

    return {
        plan: isPro ? 'PRO' : 'FREE',
        status,
        currentPeriod:
            current === null
                ? null
                : {
                      startsAt: current.periodStart.toISOString(),
                      endsAt: current.periodEnd.toISOString(),
                  },
        paidThrough: latest === null ? null : latest.periodEnd.toISOString(),
        pricePaise: PRO_PRICE_PAISE,
        limits: {
            requestsPerMinute: planLimits.requestsPerMinute,
            bookingHorizonDays: planLimits.bookingHorizonDays,
            facilities: isPro ? null : FREE_PLAN_FACILITY_LIMIT,
            activeDoorsPerFacility: isPro ? null : FREE_PLAN_ACTIVE_DOOR_LIMIT,
        },
        usage: await loadUsage(operatorOrgId),
        features: { outboundWebhooks: isPro, monthlyStatements: isPro },
        webhookEndpoint: await findWebhookEndpointSummary(operatorOrgId),
    };
};
