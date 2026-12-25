import {
    AppointmentEventType,
    AppointmentStatus,
    UserRole,
    type DoorType,
} from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { carrierMoneyUrl, operatorLedgerUrl } from '../../infra/mail/email-links.js';
import { EMAIL_JOB_NAME } from '../../infra/mail/email.worker.js';
import type { MailMessage } from '../../infra/mail/mailer.js';
import {
    emailJobId,
    gatePassJobId,
    receiptJobId,
    statementEmailSource,
    statementJobId,
} from '../../infra/queue/job-ids.js';
import { ENQUEUE_TIMEOUT_MS, enqueue, getQueue } from '../../infra/queue/queues.js';
import { presignGetPdf } from '../../infra/storage/presign.js';
import { objectExists } from '../../infra/storage/s3-client.js';
import { AppError, resourceNotFound } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import { withTimeout } from '../../shared/timeout.js';
import {
    assertAppointmentAccess,
    findAppointmentRow,
} from '../appointments/appointments.service.js';
import type { AccessClaims } from '../identity/token.service.js';
import type { StatementQuery } from '../ledger/ledger.validation.js';
import {
    gatePassFilename,
    gatePassObjectKey,
    statementFilename,
    statementObjectKey,
} from './document-keys.js';
import type { GatePassInput, GatePassReason } from './gate-pass.pdf.js';
import { findStatementPairs, STATEMENT_TIME_ZONE, type StatementPair } from './statement-source.js';

export const GATE_PASS_JOB = 'gate-pass';
export const GATE_PASS_LINK_TTL_SECONDS = 900;
export const RECEIPT_JOB = 'receipt';
export const RECEIPT_LINK_TTL_SECONDS = 900;
export const STATEMENT_JOB = 'statement';
export const STATEMENT_LINK_TTL_SECONDS = 900;
export const MONTHLY_STATEMENTS_JOB = 'monthly-statements';

// 02:00 India time on the 1st: the previous month has closed for every facility we bill.
const MONTHLY_STATEMENTS_PATTERN = '0 2 1 * *';

export interface ReceiptJobData {
    paymentId: string;
}

export interface StatementJobData {
    operatorOrgId: string;
    carrierOrgId: string;
    month: string;
}

export interface StatementDownload {
    url: string;
    expiresIn: number;
}

/** The events that change what is printed on a pass, so each one issues a new version. */
export const GATE_PASS_EVENT_TYPES: AppointmentEventType[] = [
    AppointmentEventType.CONFIRMED,
    AppointmentEventType.RESCHEDULED,
    AppointmentEventType.DOOR_CHANGED,
];

// A pass is useful until the truck leaves; a finished or cancelled booking has none.
const GATE_PASS_STATUSES: AppointmentStatus[] = [
    AppointmentStatus.CONFIRMED,
    AppointmentStatus.CHECKED_IN,
    AppointmentStatus.AT_DOOR,
];

export interface GatePassJobData {
    appointmentId: string;
    eventId: string;
}

export type GatePassDownload = { ready: true; url: string; expiresIn: number } | { ready: false };

/** The issuing event joined with the appointment as it is now, ready for the PDF layout. */
export interface GatePassSource {
    issuedFor: GatePassReason;
    issuedAt: Date;
    status: AppointmentStatus;
    startsAt: Date;
    endsAt: Date;
    palletCount: number;
    loadReference: string;
    isWalkIn: boolean;
    facilityName: string;
    timezone: string;
    graceMinutes: number;
    doorCode: string;
    doorType: DoorType;
    carrierName: string;
}

const logger = createLogger('documents');

export const isGatePassStatus = (status: AppointmentStatus): boolean => {
    return GATE_PASS_STATUSES.includes(status);
};

/** UUIDv7 ids sort in creation order, so the highest issuing event is the current pass. */
export const findLatestGatePassEventId = async (appointmentId: string): Promise<string | null> => {
    const event = await prisma.appointmentEvent.findFirst({
        where: { appointmentId, eventType: { in: GATE_PASS_EVENT_TYPES } },
        orderBy: { id: 'desc' },
        select: { id: true },
    });

    return event?.id ?? null;
};

export const loadGatePassSource = async (
    appointmentId: string,
    eventId: string,
): Promise<GatePassSource | null> => {
    const rows = await prisma.$queryRaw<GatePassSource[]>`
        SELECT e.event_type::text AS "issuedFor",
               e.occurred_at AS "issuedAt",
               a.status::text AS status,
               a.starts_at AS "startsAt",
               a.ends_at AS "endsAt",
               a.pallet_count AS "palletCount",
               a.load_reference AS "loadReference",
               a.is_walk_in AS "isWalkIn",
               f.name AS "facilityName",
               f.timezone,
               f.grace_minutes AS "graceMinutes",
               d.code AS "doorCode",
               d.door_type::text AS "doorType",
               c.name AS "carrierName"
          FROM appointment_events e
          JOIN appointments a ON a.id = e.appointment_id
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          JOIN organizations c ON c.id = a.carrier_org_id
         WHERE e.id = ${eventId}::uuid
           AND e.appointment_id = ${appointmentId}::uuid
    `;

    return rows[0] ?? null;
};

export const buildGatePassInput = (
    appOrigin: string,
    appointmentId: string,
    eventId: string,
    source: GatePassSource,
): GatePassInput => {
    return {
        appOrigin,
        passId: eventId,
        issuedFor: source.issuedFor,
        issuedAt: source.issuedAt.toISOString(),
        appointmentId,
        facilityName: source.facilityName,
        timeZone: source.timezone,
        carrierName: source.carrierName,
        loadReference: source.loadReference,
        doorCode: source.doorCode,
        doorType: source.doorType,
        palletCount: source.palletCount,
        startsAt: source.startsAt.toISOString(),
        endsAt: source.endsAt.toISOString(),
        graceMinutes: source.graceMinutes,
        isWalkIn: source.isWalkIn,
    };
};

/**
 * Post-commit hook for book, walk-in, reschedule and door move. The change is already committed,
 * so a Redis outage is only logged: the first download finds the PDF missing and re-queues it.
 */
export const queueLatestGatePass = async (appointmentId: string): Promise<void> => {
    try {
        const eventId = await findLatestGatePassEventId(appointmentId);

        if (eventId === null) {
            return;
        }

        const data: GatePassJobData = { appointmentId, eventId };
        await enqueue('documents', GATE_PASS_JOB, data, { jobId: gatePassJobId(eventId) });
    } catch (error) {
        logger.warn({ err: error, appointmentId }, 'Gate pass not queued after commit');
    }
};

/**
 * Self-heal for a missing PDF. add() is ignored while BullMQ still holds the id: fine when the
 * job is waiting or running, but a retained failed job would never run again, so it is retried.
 */
const requestDocument = async (jobName: string, data: object, jobId: string): Promise<void> => {
    const existing = await withTimeout(
        getQueue('documents').getJob(jobId),
        ENQUEUE_TIMEOUT_MS,
        `find ${jobName} job`,
    );

    if (existing !== undefined && (await existing.isFailed())) {
        await withTimeout(existing.retry('failed'), ENQUEUE_TIMEOUT_MS, `retry ${jobName} job`);
        return;
    }

    await enqueue('documents', jobName, data, { jobId });
};

const requestGatePass = async (data: GatePassJobData): Promise<void> => {
    await requestDocument(GATE_PASS_JOB, data, gatePassJobId(data.eventId));
};

/** Post-commit hook for a capture; a lost job self-heals on the first receipt download. */
export const queueReceipt = async (paymentId: string): Promise<void> => {
    try {
        const data: ReceiptJobData = { paymentId };
        await enqueue('documents', RECEIPT_JOB, data, { jobId: receiptJobId(paymentId) });
    } catch (error) {
        logger.warn({ err: error, paymentId }, 'Receipt not queued after commit');
    }
};

/** Same self-heal as the gate pass; throws so the download route can answer 503. */
export const requestReceipt = async (paymentId: string): Promise<void> => {
    const data: ReceiptJobData = { paymentId };
    await requestDocument(RECEIPT_JOB, data, receiptJobId(paymentId));
};

const dependencyUnavailable = (error: unknown, what: string): AppError => {
    logger.warn({ err: error }, `${what} unavailable`);
    return new AppError('DEPENDENCY_UNAVAILABLE', `${what} is temporarily unavailable`, 503);
};

/** One render job per pair; the ids make a retried schedule run add nothing twice. */
export const queueMonthlyStatements = async (month: string): Promise<number> => {
    const pairs = await findStatementPairs(month);

    for (const pair of pairs) {
        const data: StatementJobData = { ...pair, month };
        const jobId = statementJobId(pair.operatorOrgId, pair.carrierOrgId, month);

        await enqueue('documents', STATEMENT_JOB, data, { jobId });
    }

    return pairs.length;
};

/**
 * Queues only the statements that are not stored yet, so a restart later in the month never
 * renders or emails one twice. The carrier copy is uploaded last: if it exists, both do.
 */
export const queueMissingStatements = async (month: string): Promise<number> => {
    const pairs = await findStatementPairs(month);
    let queued = 0;

    for (const pair of pairs) {
        const key = statementObjectKey(pair.operatorOrgId, pair.carrierOrgId, month, 'CARRIER');

        if (await objectExists(key)) {
            continue;
        }

        const data: StatementJobData = { ...pair, month };
        const jobId = statementJobId(pair.operatorOrgId, pair.carrierOrgId, month);

        await requestDocument(STATEMENT_JOB, data, jobId);
        queued += 1;
    }

    return queued;
};

/** Upsert keeps one schedule however many worker replicas start. */
export const scheduleMonthlyStatements = async (): Promise<void> => {
    await getQueue('maintenance').upsertJobScheduler(
        MONTHLY_STATEMENTS_JOB,
        { pattern: MONTHLY_STATEMENTS_PATTERN, tz: STATEMENT_TIME_ZONE },
        { name: MONTHLY_STATEMENTS_JOB, data: {} },
    );
};

/** Link-only emails after both copies are stored; ids stop a retried job emailing twice. */
export const queueStatementEmails = async (
    data: StatementJobData,
    closingBalancePaise: number,
): Promise<void> => {
    const organizations = await prisma.organization.findMany({
        where: { id: { in: [data.operatorOrgId, data.carrierOrgId] } },
        select: {
            id: true,
            name: true,
            users: {
                where: {
                    role: { in: [UserRole.OPERATOR_ADMIN, UserRole.CARRIER_DISPATCHER] },
                    emailVerifiedAt: { not: null },
                },
                orderBy: { id: 'asc' },
                select: { id: true, email: true },
            },
        },
    });
    const operator = organizations.find((org) => org.id === data.operatorOrgId);
    const carrier = organizations.find((org) => org.id === data.carrierOrgId);

    if (operator === undefined || carrier === undefined) {
        return;
    }

    const source = statementEmailSource(data.operatorOrgId, data.carrierOrgId, data.month);
    const copies = [
        {
            recipient: 'OPERATOR' as const,
            users: operator.users,
            other: carrier,
            statementsUrl: operatorLedgerUrl(carrier.id),
        },
        {
            recipient: 'CARRIER' as const,
            users: carrier.users,
            other: operator,
            statementsUrl: carrierMoneyUrl(),
        },
    ];

    for (const copy of copies) {
        for (const user of copy.users) {
            const message: MailMessage = {
                template: 'monthly-statement',
                to: user.email,
                data: {
                    recipient: copy.recipient,
                    counterpartyName: copy.other.name,
                    month: data.month,
                    closingBalancePaise,
                    statementsUrl: copy.statementsUrl,
                },
            };

            await enqueue('emails', EMAIL_JOB_NAME, message, {
                jobId: emailJobId(source, user.id),
            });
        }
    }
};

const hasWorkedTogether = async (pair: StatementPair): Promise<boolean> => {
    const rows = await prisma.$queryRaw<{ found: number }[]>`
        SELECT 1 AS found
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE f.organization_id = ${pair.operatorOrgId}::uuid
           AND a.carrier_org_id = ${pair.carrierOrgId}::uuid
         LIMIT 1
    `;

    return rows.length > 0;
};

/**
 * Operators download their copy for a carrier, carriers theirs for an operator. A counterparty
 * the caller never worked with is a plain 404; a month that was never generated is
 * STATEMENT_NOT_FOUND, and downloading never starts a generation.
 */
export const getStatementDownload = async (
    auth: AccessClaims,
    query: StatementQuery,
): Promise<StatementDownload> => {
    if (auth.orgId === null) {
        throw new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
    }

    const isOperator = auth.role === UserRole.OPERATOR_ADMIN;
    const pair: StatementPair = isOperator
        ? { operatorOrgId: auth.orgId, carrierOrgId: query.counterpartyOrgId }
        : { operatorOrgId: query.counterpartyOrgId, carrierOrgId: auth.orgId };

    if (!(await hasWorkedTogether(pair))) {
        throw resourceNotFound();
    }

    const recipient = isOperator ? 'OPERATOR' : 'CARRIER';
    const key = statementObjectKey(pair.operatorOrgId, pair.carrierOrgId, query.month, recipient);
    let stored: boolean;

    try {
        stored = await objectExists(key);
    } catch (error) {
        throw dependencyUnavailable(error, 'Document storage');
    }

    if (!stored) {
        const message = `No statement was generated for ${query.month}`;
        throw new AppError('STATEMENT_NOT_FOUND', message, 404, { month: query.month });
    }

    const filename = statementFilename(query.month);
    const link = await presignGetPdf(key, filename, STATEMENT_LINK_TTL_SECONDS);

    return { url: link.url, expiresIn: STATEMENT_LINK_TTL_SECONDS };
};

/** 200 with a short-lived link when the current pass is stored, otherwise 202 and a re-queue. */
export const getGatePassDownload = async (
    auth: AccessClaims,
    appointmentId: string,
): Promise<GatePassDownload> => {
    const row = await findAppointmentRow(prisma, appointmentId);

    if (row === null) {
        throw resourceNotFound();
    }

    // Another tenant's appointment answers 404 like a missing one, so ids never leak.
    assertAppointmentAccess(auth, row, 'read');

    if (!isGatePassStatus(row.status)) {
        const message = `The appointment is ${row.status}, so it has no gate pass`;
        throw new AppError('INVALID_STATE', message, 409, { status: row.status });
    }

    const eventId = await findLatestGatePassEventId(row.id);

    if (eventId === null) {
        throw new Error(`Appointment ${row.id} has no gate pass event`);
    }

    // A reschedule or door move issues a new event, so an older PDF is simply never looked up.
    const key = gatePassObjectKey(row.id, eventId);
    let stored: boolean;

    try {
        stored = await objectExists(key);
    } catch (error) {
        throw dependencyUnavailable(error, 'Document storage');
    }

    if (stored) {
        const link = await presignGetPdf(key, gatePassFilename(row.id), GATE_PASS_LINK_TTL_SECONDS);
        return { ready: true, url: link.url, expiresIn: GATE_PASS_LINK_TTL_SECONDS };
    }

    try {
        await requestGatePass({ appointmentId: row.id, eventId });
    } catch (error) {
        throw dependencyUnavailable(error, 'Document queue');
    }

    return { ready: false };
};
