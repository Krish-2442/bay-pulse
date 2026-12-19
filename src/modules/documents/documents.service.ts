import {
    AppointmentEventType,
    AppointmentStatus,
    type DoorType,
} from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { gatePassJobId, receiptJobId } from '../../infra/queue/job-ids.js';
import { ENQUEUE_TIMEOUT_MS, enqueue, getQueue } from '../../infra/queue/queues.js';
import { presignGetPdf } from '../../infra/storage/presign.js';
import { objectExists } from '../../infra/storage/s3-client.js';
import { AppError } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import { withTimeout } from '../../shared/timeout.js';
import {
    assertAppointmentAccess,
    findAppointmentRow,
} from '../appointments/appointments.service.js';
import type { AccessClaims } from '../identity/token.service.js';
import { gatePassFilename, gatePassObjectKey } from './document-keys.js';
import type { GatePassInput, GatePassReason } from './gate-pass.pdf.js';

export const GATE_PASS_JOB = 'gate-pass';
export const GATE_PASS_LINK_TTL_SECONDS = 900;
export const RECEIPT_JOB = 'receipt';
export const RECEIPT_LINK_TTL_SECONDS = 900;

export interface ReceiptJobData {
    paymentId: string;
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

const notFound = (): AppError => new AppError('NOT_FOUND', 'Resource not found', 404);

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

/** 200 with a short-lived link when the current pass is stored, otherwise 202 and a re-queue. */
export const getGatePassDownload = async (
    auth: AccessClaims,
    appointmentId: string,
): Promise<GatePassDownload> => {
    const row = await findAppointmentRow(prisma, appointmentId);

    if (row === null) {
        throw notFound();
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
