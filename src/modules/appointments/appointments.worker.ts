import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { AppointmentStatus } from '../../generated/prisma/enums.js';
import { prisma } from '../../infra/db/prisma-client.js';
import { getQueue } from '../../infra/queue/queues.js';
import { expireStalePayments } from '../billing/payments.service.js';
import { MONTHLY_STATEMENTS_JOB, queueMonthlyStatements } from '../documents/documents.service.js';
import { previousMonth } from '../documents/statement-source.js';
import { announceAppointmentChange } from '../stream/stream-events.js';
import {
    DETENTION_JOB,
    loadJobContext,
    NO_SHOW_JOB,
    queueDetentionEmails,
    queueNoShowFeeEmails,
    queueReminderEmails,
    REMINDER_JOB,
    type DetentionJobData,
    type TimerJobData,
} from './appointment-jobs.js';
import { detentionClockStart, detentionStartsAt } from './departure-charges.js';
import { markNoShow } from './yard.service.js';

export const SWEEPER_JOB = 'no-show-sweeper';
// 5 minutes locally; production stretches it so a free database is not kept awake all day.
export const SWEEP_INTERVAL_MS = env.NO_SHOW_SWEEP_INTERVAL_MS;

const TIMER_CONCURRENCY = 5;
const SWEEP_BATCH_SIZE = 100;
const SWEEP_MAX_BATCHES = 10;

const timerDataSchema = z.object({ appointmentId: z.uuid(), startMs: z.number().int() });
const detentionDataSchema = z.object({ appointmentId: z.uuid() });

// Job data arrives as JSON from Redis (Bull Board can even add jobs by hand), so it is checked;
// malformed data never becomes valid on a retry.
const parseJobData = <T>(schema: z.ZodType<T>, job: Job): T => {
    const result = schema.safeParse(job.data);

    if (!result.success) {
        throw new UnrecoverableError(`Job ${job.id} has invalid data: ${result.error.message}`);
    }

    return result.data;
};

/** Two hours before the slot: remind the carrier, unless the booking moved or ended since. */
export const runReminder = async (data: TimerJobData, jobId: string): Promise<string> => {
    const context = await loadJobContext(data.appointmentId);

    // A reschedule gave the booking a new start (and its own new timer); this one is stale.
    if (context === null || context.status !== AppointmentStatus.CONFIRMED) {
        return 'skipped: booking no longer confirmed';
    }

    if (context.startsAt.getTime() !== data.startMs) {
        return 'skipped: booking was rescheduled';
    }

    if (context.startsAt.getTime() <= context.dbNow.getTime()) {
        return 'skipped: slot already started';
    }

    const queued = await queueReminderEmails(context, jobId);
    return `queued ${queued} reminder emails`;
};

/**
 * End of the grace period. markNoShow re-checks everything under the appointment row lock, so a
 * truck that checked in, a cancelled booking or a duplicate run all end as a harmless false.
 */
export const runNoShowCheck = async (data: TimerJobData): Promise<string> => {
    const marked = await markNoShow(data.appointmentId);

    if (marked) {
        const queued = await queueNoShowFeeEmails(data.appointmentId);
        return `marked no-show, queued ${queued} fee emails`;
    }

    const context = await loadJobContext(data.appointmentId);

    if (context === null || context.startsAt.getTime() !== data.startMs) {
        return 'skipped: booking was rescheduled';
    }

    // Still confirmed for this very slot means BullMQ fired on the app clock a moment before the
    // database clock passed the deadline; throwing lets the backoff retry land after it.
    if (context.status === AppointmentStatus.CONFIRMED) {
        throw new Error('No-show check ran before the grace period ended');
    }

    return 'skipped: already checked in, cancelled or marked';
};

/** Free time is over for a truck still in the yard: tell the operator's yard staff. */
export const runDetentionAlert = async (data: DetentionJobData, jobId: string): Promise<string> => {
    const context = await loadJobContext(data.appointmentId);

    if (context === null || context.checkedInAt === null) {
        return 'skipped: truck never checked in';
    }

    const inYard =
        context.status === AppointmentStatus.CHECKED_IN ||
        context.status === AppointmentStatus.AT_DOOR;

    if (!inYard) {
        return 'skipped: truck already left the yard';
    }

    const clockStartedAt = detentionClockStart(context.checkedInAt, context.startsAt);
    const dueAt = detentionStartsAt(clockStartedAt, context.freeMinutes);

    if (context.dbNow.getTime() < dueAt.getTime()) {
        throw new Error('Detention alert ran before free time ended');
    }

    // Best effort and full state: a retry of this job repeats the event harmlessly.
    await announceAppointmentChange('detention.started', data.appointmentId);
    const queued = await queueDetentionEmails(context, clockStartedAt, jobId);
    return `queued ${queued} detention alerts`;
};

export const processAppointmentTimer = async (job: Job): Promise<string> => {
    const jobId = job.id ?? job.name;

    switch (job.name) {
        case REMINDER_JOB:
            return runReminder(parseJobData(timerDataSchema, job), jobId);
        case NO_SHOW_JOB:
            return runNoShowCheck(parseJobData(timerDataSchema, job));
        case DETENTION_JOB:
            return runDetentionAlert(parseJobData(detentionDataSchema, job), jobId);
        default:
            throw new UnrecoverableError(`Unknown appointment timer "${job.name}"`);
    }
};

interface DueAppointment {
    id: string;
}

// Oldest first; starts_at <= now() lets the partial index on CONFIRMED rows bound the scan.
const findDueNoShows = (limit: number): Promise<DueAppointment[]> => {
    return prisma.$queryRaw<DueAppointment[]>`
        SELECT a.id
          FROM appointments a
          JOIN dock_doors d ON d.id = a.dock_door_id
          JOIN facilities f ON f.id = d.facility_id
         WHERE a.status = 'CONFIRMED'
           AND a.starts_at <= now()
           AND a.starts_at + f.grace_minutes * interval '1 minute' <= now()
         ORDER BY a.starts_at, a.id
         LIMIT ${limit}::int
    `;
};

/**
 * The safety net for the dual-write gap: a booking whose no-show timer was never queued (Redis
 * was down after COMMIT) or was lost is still marked within five minutes. Bounded per run.
 */
export const sweepMissedNoShows = async (): Promise<number> => {
    let marked = 0;

    for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch += 1) {
        const due = await findDueNoShows(SWEEP_BATCH_SIZE);

        for (const appointment of due) {
            // false = a timer or a check-in got there first, which is fine.
            const changed = await markNoShow(appointment.id);

            if (changed) {
                marked += 1;
                await queueNoShowFeeEmails(appointment.id);
            }
        }

        if (due.length < SWEEP_BATCH_SIZE) {
            break;
        }
    }

    return marked;
};

export const processMaintenanceJob = async (job: Job): Promise<string> => {
    switch (job.name) {
        case SWEEPER_JOB: {
            const marked = await sweepMissedNoShows();
            const expired = await expireStalePayments();
            return `marked ${marked} missed appointments as no-show, expired ${expired} payments`;
        }
        case MONTHLY_STATEMENTS_JOB: {
            const month = previousMonth(new Date());
            const queued = await queueMonthlyStatements(month);
            return `queued ${queued} statements for ${month}`;
        }
        default:
            throw new UnrecoverableError(`Unknown maintenance job "${job.name}"`);
    }
};

/** Upsert is idempotent: every worker replica may call it at boot and one schedule remains. */
export const scheduleNoShowSweeper = async (): Promise<void> => {
    await getQueue('maintenance').upsertJobScheduler(
        SWEEPER_JOB,
        { every: SWEEP_INTERVAL_MS },
        { name: SWEEPER_JOB, data: {} },
    );
};

export const createAppointmentTimersWorker = (connection: Redis): Worker => {
    return new Worker('appointment-timers', processAppointmentTimer, {
        connection,
        concurrency: TIMER_CONCURRENCY,
    });
};

// One sweep at a time: two overlapping sweeps would only race each other for the same rows.
export const createMaintenanceWorker = (connection: Redis): Worker => {
    return new Worker('maintenance', processMaintenanceJob, { connection, concurrency: 1 });
};
