import { createHmac, randomBytes } from 'node:crypto';

import { env } from '../../config/env.js';
import { AppointmentEventType } from '../../generated/prisma/enums.js';
import type { ValidationIssue } from '../../http/validate.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { webhookJobId } from '../../infra/queue/job-ids.js';
import { enqueue } from '../../infra/queue/queues.js';
import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import { encryptSecret } from '../../shared/secret-box.js';
import type { AppointmentChangeType } from '../stream/stream.validation.js';
import type {
    WebhookEndpointBody,
    WebhookEndpointSecret,
    WebhookEndpointSummary,
} from './billing.validation.js';
import { getEntitlements } from './entitlements.service.js';
import { resolveWebhookTarget, UnsafeWebhookUrlError, webhookUrlPolicy } from './ssrf-guard.js';

export type WebhookEventType =
    | 'appointment.confirmed'
    | 'appointment.checked_in'
    | 'appointment.completed'
    | 'appointment.no_show'
    | 'appointment.cancelled'
    | 'payment.captured';

export type DeliveryOutcome = 'delivered' | 'retry' | 'give-up';

export interface WebhookJobData {
    eventId: string;
}

export interface WebhookPayload {
    id: string;
    type: WebhookEventType;
    occurredAt: string;
    data: {
        appointmentId: string;
        facilityId: string;
        doorCode: string;
        carrierName: string;
        loadReference: string;
        status: string;
        startsAt: string;
        endsAt: string;
        amountPaise?: number;
    };
}

/** One event joined with what the receiver needs and where it goes. */
export interface WebhookDelivery {
    operatorOrgId: string;
    webhookUrl: string | null;
    webhookSecretEnc: string | null;
    payload: WebhookPayload | null;
}

interface DeliveryRow {
    eventId: string;
    eventType: string;
    occurredAt: Date;
    amountPaise: number | null;
    appointmentId: string;
    status: string;
    startsAt: Date;
    endsAt: Date;
    loadReference: string;
    doorCode: string;
    facilityId: string;
    operatorOrgId: string;
    carrierName: string;
    webhookUrl: string | null;
    webhookSecretEnc: string | null;
}

interface HookTarget {
    status: string;
    operatorOrgId: string;
    hasEndpoint: boolean;
}

export const WEBHOOK_DELIVER_JOB = 'deliver';
export const WEBHOOK_TIMEOUT_MS = 10_000;

// A status change only produces a webhook when it lands on one of these.
const STATUS_EVENTS: AppointmentEventType[] = [
    AppointmentEventType.CHECKED_IN,
    AppointmentEventType.COMPLETED,
    AppointmentEventType.NO_SHOW,
    AppointmentEventType.CANCELLED,
];

const logger = createLogger('webhooks');

export const webhookTypeOf = (eventType: string): WebhookEventType | null => {
    switch (eventType) {
        case 'CONFIRMED':
            return 'appointment.confirmed';
        case 'CHECKED_IN':
            return 'appointment.checked_in';
        case 'COMPLETED':
            return 'appointment.completed';
        case 'NO_SHOW':
            return 'appointment.no_show';
        case 'CANCELLED':
            return 'appointment.cancelled';
        case 'PAYMENT_CAPTURED':
            return 'payment.captured';
        default:
            return null;
    }
};

/** A walk-in is created already checked in, so a new appointment can carry two events. */
export const eventTypesFor = (
    change: AppointmentChangeType,
    status: string,
): AppointmentEventType[] => {
    if (change === 'appointment.created') {
        return [AppointmentEventType.CONFIRMED, AppointmentEventType.CHECKED_IN];
    }

    if (change !== 'appointment.status_changed') {
        return [];
    }

    return STATUS_EVENTS.filter((eventType) => eventType === status);
};

export const classifyDeliveryStatus = (status: number): DeliveryOutcome => {
    if (status >= 200 && status < 300) {
        return 'delivered';
    }

    if (status === 408 || status === 429 || status >= 500) {
        return 'retry';
    }

    return 'give-up';
};

export const newWebhookSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

/** The timestamp is signed too, so a captured request cannot be replayed later as fresh. */
export const signWebhookBody = (secret: string, timestamp: number, body: string): string => {
    const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    return `sha256=${digest}`;
};

export const buildDeliveryHeaders = (
    eventId: string,
    secret: string,
    body: string,
    nowMs: number,
): Record<string, string> => {
    const timestamp = Math.floor(nowMs / 1000);

    return {
        'Content-Type': 'application/json',
        'User-Agent': 'BayPulse-Webhooks/1.0',
        'X-BayPulse-Event-Id': eventId,
        'X-BayPulse-Timestamp': String(timestamp),
        'X-BayPulse-Signature': signWebhookBody(secret, timestamp, body),
    };
};

const unsafeUrl = (message: string): AppError => {
    const issue: ValidationIssue = { location: 'body', path: 'url', code: 'unsafe_url', message };
    return new AppError('VALIDATION_FAILED', message, 400, { issues: [issue] });
};

/** Every save rotates the secret; it is returned once here and only stored encrypted. */
export const saveWebhookEndpoint = async (
    operatorOrgId: string,
    body: WebhookEndpointBody,
): Promise<WebhookEndpointSecret> => {
    try {
        await resolveWebhookTarget(body.url, webhookUrlPolicy(env.NODE_ENV));
    } catch (error) {
        if (error instanceof UnsafeWebhookUrlError) {
            throw unsafeUrl(error.message);
        }

        throw error;
    }

    const secret = newWebhookSecret();

    await prisma.organization.update({
        where: { id: operatorOrgId },
        data: {
            webhookUrl: body.url,
            webhookSecretEnc: encryptSecret(secret, env.WEBHOOK_SECRET_ENC_KEY),
        },
    });

    return { url: body.url, secret };
};

export const deleteWebhookEndpoint = async (operatorOrgId: string): Promise<void> => {
    await prisma.organization.update({
        where: { id: operatorOrgId },
        data: { webhookUrl: null, webhookSecretEnc: null },
    });
};

export const findWebhookEndpointSummary = async (
    operatorOrgId: string,
): Promise<WebhookEndpointSummary | null> => {
    const organization = await prisma.organization.findUnique({
        where: { id: operatorOrgId },
        select: { webhookUrl: true, webhookSecretEnc: true },
    });

    if (organization === null || organization.webhookUrl === null) {
        return null;
    }

    return { url: organization.webhookUrl, hasSecret: organization.webhookSecretEnc !== null };
};

const isProOperator = async (operatorOrgId: string): Promise<boolean> => {
    const entitlements = await getEntitlements(operatorOrgId);
    return entitlements?.plan === 'PRO';
};

const enqueueDelivery = async (eventId: string): Promise<void> => {
    const data: WebhookJobData = { eventId };
    await enqueue('webhooks-out', WEBHOOK_DELIVER_JOB, data, { jobId: webhookJobId(eventId) });
};

/**
 * Post-commit hook for appointment changes. Only Pro operators with a saved endpoint get jobs;
 * the worker checks both again before sending. Never throws: the change already committed.
 */
export const queueAppointmentWebhooks = async (
    change: AppointmentChangeType,
    appointmentId: string,
): Promise<void> => {
    try {
        const rows = await prisma.$queryRaw<HookTarget[]>`
            SELECT a.status::text AS status,
                   f.organization_id AS "operatorOrgId",
                   (op.webhook_url IS NOT NULL) AS "hasEndpoint"
              FROM appointments a
              JOIN dock_doors d ON d.id = a.dock_door_id
              JOIN facilities f ON f.id = d.facility_id
              JOIN organizations op ON op.id = f.organization_id
             WHERE a.id = ${appointmentId}::uuid
        `;
        const target = rows[0];

        if (target === undefined || !target.hasEndpoint) {
            return;
        }

        const eventTypes = eventTypesFor(change, target.status);

        if (eventTypes.length === 0 || !(await isProOperator(target.operatorOrgId))) {
            return;
        }

        const events = await prisma.appointmentEvent.findMany({
            where: { appointmentId, eventType: { in: eventTypes } },
            orderBy: { id: 'asc' },
            select: { id: true },
        });

        for (const event of events) {
            await enqueueDelivery(event.id);
        }
    } catch (error) {
        logger.warn({ err: error, appointmentId, change }, 'Appointment webhook not queued');
    }
};

/** Post-commit hook for a settlement capture; never throws. */
export const queuePaymentWebhook = async (paymentId: string): Promise<void> => {
    try {
        const rows = await prisma.$queryRaw<{ eventId: string; operatorOrgId: string }[]>`
            SELECT e.id AS "eventId", f.organization_id AS "operatorOrgId"
              FROM appointment_events e
              JOIN appointments a ON a.id = e.appointment_id
              JOIN dock_doors d ON d.id = a.dock_door_id
              JOIN facilities f ON f.id = d.facility_id
              JOIN organizations op ON op.id = f.organization_id
             WHERE e.payment_id = ${paymentId}::uuid
               AND op.webhook_url IS NOT NULL
        `;
        const target = rows[0];

        if (target === undefined || !(await isProOperator(target.operatorOrgId))) {
            return;
        }

        await enqueueDelivery(target.eventId);
    } catch (error) {
        logger.warn({ err: error, paymentId }, 'Payment webhook not queued');
    }
};

const toPayload = (row: DeliveryRow): WebhookPayload | null => {
    const type = webhookTypeOf(row.eventType);

    if (type === null) {
        return null;
    }

    const payload: WebhookPayload = {
        id: row.eventId,
        type,
        occurredAt: row.occurredAt.toISOString(),
        data: {
            appointmentId: row.appointmentId,
            facilityId: row.facilityId,
            doorCode: row.doorCode,
            carrierName: row.carrierName,
            loadReference: row.loadReference,
            status: row.status,
            startsAt: row.startsAt.toISOString(),
            endsAt: row.endsAt.toISOString(),
        },
    };

    if (row.amountPaise !== null) {
        payload.data.amountPaise = row.amountPaise;
    }

    return payload;
};

/** Read at send time, so the current endpoint and secret are used even after a rotation. */
export const loadWebhookDelivery = async (eventId: string): Promise<WebhookDelivery | null> => {
    const rows = await prisma.$queryRaw<DeliveryRow[]>`
        SELECT e.id AS "eventId",
               e.event_type::text AS "eventType",
               e.occurred_at AS "occurredAt",
               p.amount_paise AS "amountPaise",
               a.id AS "appointmentId",
               a.status::text AS status,
               a.starts_at AS "startsAt",
               a.ends_at AS "endsAt",
               a.load_reference AS "loadReference",
               d.code AS "doorCode",
               f.id AS "facilityId",
               f.organization_id AS "operatorOrgId",
               c.name AS "carrierName",
               op.webhook_url AS "webhookUrl",
               op.webhook_secret_enc AS "webhookSecretEnc"
          FROM appointment_events e
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          JOIN organizations op ON op.id = f.organization_id
          JOIN organizations c ON c.id = a.carrier_org_id
          LEFT JOIN payments p ON p.id = e.payment_id
         WHERE e.id = ${eventId}::uuid
    `;
    const row = rows[0];

    if (row === undefined) {
        return null;
    }

    return {
        operatorOrgId: row.operatorOrgId,
        webhookUrl: row.webhookUrl,
        webhookSecretEnc: row.webhookSecretEnc,
        payload: toPayload(row),
    };
};
