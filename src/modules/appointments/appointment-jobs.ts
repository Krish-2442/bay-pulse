import type { JobsOptions } from 'bullmq';

import { env } from '../../config/env.js';
import { UserRole, type AppointmentStatus, type DoorType } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { EMAIL_JOB_NAME } from '../../infra/mail/email.worker.js';
import type { MailMessage } from '../../infra/mail/mailer.js';
import {
    detentionJobId,
    emailJobId,
    noShowFeeEmailSource,
    noShowJobId,
    reminderJobId,
} from '../../infra/queue/job-ids.js';
import { enqueue } from '../../infra/queue/queues.js';
import { createLogger } from '../../shared/logger.js';
import type { Departure } from './appointments.validation.js';
import { detentionClockStart, detentionStartsAt } from './departure-charges.js';

/** Reminder and no-show timers carry the start they were scheduled for, to spot reschedules. */
export interface TimerJobData {
    appointmentId: string;
    startMs: number;
}

export interface DetentionJobData {
    appointmentId: string;
}

/** Everything a timer or an email needs about one appointment, read on the database clock. */
export interface JobContext {
    id: string;
    status: AppointmentStatus;
    startsAt: Date;
    endsAt: Date;
    loadReference: string;
    palletCount: number;
    carrierOrgId: string;
    carrierName: string;
    operatorOrgId: string;
    facilityId: string;
    facilityName: string;
    timezone: string;
    doorCode: string;
    doorType: DoorType;
    graceMinutes: number;
    freeMinutes: number;
    detentionBlockPaise: number;
    noShowFeePaise: number;
    checkedInAt: Date | null;
    dbNow: Date;
}

interface Recipient {
    id: string;
    email: string;
}

export const REMINDER_JOB = 'reminder';
export const NO_SHOW_JOB = 'no-show-check';
export const DETENTION_JOB = 'detention-alert';
export const REMINDER_LEAD_MS = 2 * 60 * 60 * 1000;

const MINUTE_MS = 60_000;
const CARRIER_ROLES: UserRole[] = [UserRole.CARRIER_DISPATCHER];
const YARD_ROLES: UserRole[] = [UserRole.OPERATOR_ADMIN, UserRole.GATE_CLERK];

const logger = createLogger('appointment-jobs');

export const loadJobContext = async (appointmentId: string): Promise<JobContext | null> => {
    const rows = await prisma.$queryRaw<JobContext[]>`
        SELECT a.id,
               a.status::text AS status,
               a.starts_at AS "startsAt",
               a.ends_at AS "endsAt",
               a.load_reference AS "loadReference",
               a.pallet_count AS "palletCount",
               a.carrier_org_id AS "carrierOrgId",
               c.name AS "carrierName",
               f.organization_id AS "operatorOrgId",
               f.id AS "facilityId",
               f.name AS "facilityName",
               f.timezone,
               d.code AS "doorCode",
               d.door_type::text AS "doorType",
               f.grace_minutes AS "graceMinutes",
               f.free_minutes AS "freeMinutes",
               f.detention_block_paise AS "detentionBlockPaise",
               f.no_show_fee_paise AS "noShowFeePaise",
               ci.occurred_at AS "checkedInAt",
               now() AS "dbNow"
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
          JOIN organizations c ON c.id = a.carrier_org_id
          LEFT JOIN appointment_events ci
                 ON ci.appointment_id = a.id AND ci.event_type = 'CHECKED_IN'
         WHERE a.id = ${appointmentId}::uuid
    `;

    return rows[0] ?? null;
};

/** Verified members only: an address nobody proved they own never receives operational mail. */
const listRecipients = (organizationId: string, roles: UserRole[]): Promise<Recipient[]> => {
    return prisma.user.findMany({
        where: { organizationId, role: { in: roles }, emailVerifiedAt: { not: null } },
        orderBy: { id: 'asc' },
        select: { id: true, email: true },
    });
};

const appUrl = (path: string): string => new URL(path, env.APP_ORIGIN).toString();

/**
 * One job per recipient. With a source (a timer job), every id is deterministic, so a retried
 * timer re-adds ids BullMQ already holds and nobody receives a second copy.
 */
const queueEmails = async (
    recipients: Recipient[],
    build: (to: string) => MailMessage,
    source: string | null,
): Promise<number> => {
    for (const recipient of recipients) {
        const options: JobsOptions = {};

        if (source !== null) {
            options.jobId = emailJobId(source, recipient.id);
        }

        await enqueue('emails', EMAIL_JOB_NAME, build(recipient.email), options);
    }

    return recipients.length;
};

const bookingConfirmation = (context: JobContext, to: string): MailMessage => ({
    template: 'booking-confirmation',
    to,
    data: {
        facilityName: context.facilityName,
        timeZone: context.timezone,
        doorCode: context.doorCode,
        doorType: context.doorType,
        startsAt: context.startsAt.toISOString(),
        endsAt: context.endsAt.toISOString(),
        loadReference: context.loadReference,
        palletCount: context.palletCount,
        graceMinutes: context.graceMinutes,
        appointmentUrl: appUrl(`/appointments/${context.id}`),
    },
});

const appointmentReminder = (context: JobContext, to: string): MailMessage => ({
    template: 'appointment-reminder',
    to,
    data: {
        facilityName: context.facilityName,
        timeZone: context.timezone,
        doorCode: context.doorCode,
        startsAt: context.startsAt.toISOString(),
        loadReference: context.loadReference,
        graceMinutes: context.graceMinutes,
        appointmentUrl: appUrl(`/appointments/${context.id}`),
    },
});

const detentionAlert = (context: JobContext, clockStartedAt: Date, to: string): MailMessage => ({
    template: 'detention-alert',
    to,
    data: {
        facilityName: context.facilityName,
        timeZone: context.timezone,
        doorCode: context.doorCode,
        carrierName: context.carrierName,
        loadReference: context.loadReference,
        clockStartedAt: clockStartedAt.toISOString(),
        freeMinutes: context.freeMinutes,
        detentionBlockPaise: context.detentionBlockPaise,
        boardUrl: appUrl(`/facilities/${context.facilityId}/board`),
    },
});

const feeNotice = (
    context: JobContext,
    feeType: 'NO_SHOW' | 'LATE_CANCEL',
    amountPaise: number,
    to: string,
): MailMessage => ({
    template: 'appointment-fee',
    to,
    data: {
        feeType,
        facilityName: context.facilityName,
        timeZone: context.timezone,
        startsAt: context.startsAt.toISOString(),
        loadReference: context.loadReference,
        amountPaise,
        balancesUrl: appUrl('/balances'),
    },
});

const departureSummary = (
    context: JobContext,
    departure: Departure,
    checkedInAt: Date,
    departedAt: Date,
    to: string,
): MailMessage => ({
    template: 'departure-summary',
    to,
    data: {
        facilityName: context.facilityName,
        timeZone: context.timezone,
        doorCode: context.doorCode,
        loadReference: context.loadReference,
        checkedInAt: checkedInAt.toISOString(),
        departedAt: departedAt.toISOString(),
        dwellMinutes: departure.dwellMinutes,
        freeMinutes: context.freeMinutes,
        palletCount: departure.appointment.palletCount,
        lumperPaise: departure.lumperPaise,
        detentionBlocks: departure.detentionBlocks,
        detentionPaise: departure.detentionPaise,
        appointmentUrl: appUrl(`/appointments/${context.id}`),
    },
});

/** When free time runs out for a checked-in truck; null before check-in. */
export const detentionDueAt = (context: JobContext): Date | null => {
    if (context.checkedInAt === null) {
        return null;
    }

    const clockStartedAt = detentionClockStart(context.checkedInAt, context.startsAt);
    return detentionStartsAt(clockStartedAt, context.freeMinutes);
};

const scheduleBookingTimers = async (context: JobContext): Promise<void> => {
    const data: TimerJobData = { appointmentId: context.id, startMs: context.startsAt.getTime() };
    const now = context.dbNow.getTime();
    const reminderAt = data.startMs - REMINDER_LEAD_MS;
    const noShowAt = data.startMs + context.graceMinutes * MINUTE_MS;

    // A booking made less than two hours ahead gets no reminder: the dispatcher just made it.
    if (reminderAt > now) {
        await enqueue('appointment-timers', REMINDER_JOB, data, {
            jobId: reminderJobId(context.id, context.startsAt),
            delay: reminderAt - now,
        });
    }

    await enqueue('appointment-timers', NO_SHOW_JOB, data, {
        jobId: noShowJobId(context.id, context.startsAt),
        delay: Math.max(0, noShowAt - now),
    });
};

const scheduleDetentionAlert = async (context: JobContext): Promise<void> => {
    const dueAt = detentionDueAt(context);

    if (dueAt === null) {
        return;
    }

    const data: DetentionJobData = { appointmentId: context.id };

    await enqueue('appointment-timers', DETENTION_JOB, data, {
        jobId: detentionJobId(context.id),
        delay: Math.max(0, dueAt.getTime() - context.dbNow.getTime()),
    });
};

const requireContext = async (appointmentId: string): Promise<JobContext> => {
    const context = await loadJobContext(appointmentId);

    if (context === null) {
        throw new Error(`Appointment ${appointmentId} not found`);
    }

    return context;
};

/**
 * Runs after the database COMMIT. The change already happened, so a Redis or queue outage is
 * logged and swallowed: failing the request now would tell the client a committed booking failed.
 * The no-show sweeper covers a missed no-show timer; the other jobs are notifications.
 */
const bestEffort = async (
    label: string,
    appointmentId: string,
    work: () => Promise<void>,
): Promise<void> => {
    try {
        await work();
    } catch (error) {
        logger.warn({ err: error, appointmentId }, `${label} not queued after commit`);
    }
};

/** New or rescheduled booking: reminder and no-show timers, plus a confirmation email. */
export const onBookingConfirmed = async (appointmentId: string): Promise<void> => {
    await bestEffort('Booking timers', appointmentId, async () => {
        const context = await requireContext(appointmentId);
        await scheduleBookingTimers(context);

        const recipients = await listRecipients(context.carrierOrgId, CARRIER_ROLES);
        await queueEmails(recipients, (to) => bookingConfirmation(context, to), null);
    });
};

/** Truck checked in (or walked in): start the detention alert timer. */
export const onCheckedIn = async (appointmentId: string): Promise<void> => {
    await bestEffort('Detention timer', appointmentId, async () => {
        const context = await requireContext(appointmentId);
        await scheduleDetentionAlert(context);
    });
};

export const onLateCancelFee = async (appointmentId: string, feePaise: number): Promise<void> => {
    await bestEffort('Late-cancel fee email', appointmentId, async () => {
        const context = await requireContext(appointmentId);
        const recipients = await listRecipients(context.carrierOrgId, CARRIER_ROLES);
        const build = (to: string): MailMessage => feeNotice(context, 'LATE_CANCEL', feePaise, to);

        await queueEmails(recipients, build, null);
    });
};

/** departedAt is the COMPLETED event's time, the same instant the charges were computed at. */
export const onDeparture = async (
    appointmentId: string,
    departure: Departure,
    departedAt: Date,
): Promise<void> => {
    await bestEffort('Departure summary email', appointmentId, async () => {
        const context = await requireContext(appointmentId);
        const checkedInAt = context.checkedInAt;

        if (checkedInAt === null) {
            return;
        }

        const recipients = await listRecipients(context.carrierOrgId, CARRIER_ROLES);
        const build = (to: string): MailMessage => {
            return departureSummary(context, departure, checkedInAt, departedAt, to);
        };

        await queueEmails(recipients, build, null);
    });
};

/** Worker side: throws on failure so BullMQ retries the timer that called it. */
export const queueReminderEmails = async (context: JobContext, source: string): Promise<number> => {
    const recipients = await listRecipients(context.carrierOrgId, CARRIER_ROLES);
    return queueEmails(recipients, (to) => appointmentReminder(context, to), source);
};

export const queueDetentionEmails = async (
    context: JobContext,
    clockStartedAt: Date,
    source: string,
): Promise<number> => {
    const recipients = await listRecipients(context.operatorOrgId, YARD_ROLES);
    return queueEmails(recipients, (to) => detentionAlert(context, clockStartedAt, to), source);
};

/** A no-show happens once per appointment, so its fee email ids are keyed by the appointment. */
export const queueNoShowFeeEmails = async (appointmentId: string): Promise<number> => {
    const context = await requireContext(appointmentId);

    if (context.noShowFeePaise === 0) {
        return 0;
    }

    const recipients = await listRecipients(context.carrierOrgId, CARRIER_ROLES);
    const build = (to: string): MailMessage => {
        return feeNotice(context, 'NO_SHOW', context.noShowFeePaise, to);
    };

    return queueEmails(recipients, build, noShowFeeEmailSource(appointmentId));
};
