import { setTimeout as sleep } from 'node:timers/promises';

import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import type { AppointmentStatus } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { carrierAppointmentUrl, carrierMoneyUrl } from '../../src/infra/mail/email-links.js';
import { attachDeadLetter } from '../../src/infra/queue/dead-letter.js';
import {
    deadLetterJobId,
    emailJobId,
    noShowFeeEmailSource,
    noShowJobId,
    reminderJobId,
} from '../../src/infra/queue/job-ids.js';
import { closeConnection, createWorkerConnection, getQueue } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import {
    runNoShowCheck,
    sweepMissedNoShows,
} from '../../src/modules/appointments/appointments.worker.js';
import { newId } from '../../src/shared/ids.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    bookingBody,
    createBookingYard,
    dryDoor,
    postBooking,
    slotAt,
    type BookingYard,
} from '../helpers/booking-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await closeRedis();
});

/** A 30-minute booking timed on the database clock, the clock markNoShow decides with. */
const seedBooking = async (
    yard: BookingYard,
    doorId: string,
    startsInSeconds: number,
    status: AppointmentStatus = 'CONFIRMED',
): Promise<string> => {
    const id = newId();

    await prisma.$executeRaw`
        INSERT INTO appointments
            (id, dock_door_id, carrier_org_id, starts_at, ends_at, pallet_count, load_reference, status)
        VALUES (${id}::uuid, ${doorId}::uuid, ${yard.carrierId}::uuid,
                now() + ${startsInSeconds}::int * interval '1 second',
                now() + (${startsInSeconds}::int + 1800) * interval '1 second',
                12, 'PO-TIMER', ${status}::appointment_status)
    `;

    return id;
};

const startMsOf = async (appointmentId: string): Promise<number> => {
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
    return row.startsAt.getTime();
};

const statusOf = async (appointmentId: string): Promise<string> => {
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
    return row.status;
};

const ledgerLinesOf = (appointmentId: string) => {
    return prisma.ledgerEntry.findMany({
        where: { event: { appointmentId } },
        select: { account: true, direction: true, amountPaise: true },
    });
};

/** Polls up to 5 s: the dead-letter copy is written after BullMQ emits 'failed'. */
const waitForJob = async (queue: Queue, jobId: string): Promise<Job> => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        const job = await queue.getJob(jobId);

        if (job !== undefined) {
            return job;
        }

        await sleep(100);
    }

    throw new Error(`Job ${jobId} never appeared`);
};

describe('jobs queued after a booking commits', () => {
    it('queues the reminder, the no-show timer and the confirmation email', async () => {
        const yard = await createBookingYard();
        const startsAt = slotAt(yard.timezone, 1, '10:00');

        const response = await postBooking(app, yard, bookingBody(startsAt));
        expect(response.status).toBe(201);

        const appointmentId: string = response.body.data.id;
        const start = new Date(startsAt);
        const timers = getQueue('appointment-timers');
        const noShow = await timers.getJob(noShowJobId(appointmentId, start));
        const reminder = await timers.getJob(reminderJobId(appointmentId, start));

        expect(noShow?.name).toBe('no-show-check');
        expect(noShow?.data).toEqual({ appointmentId, startMs: start.getTime() });
        expect(await noShow?.getState()).toBe('delayed');
        expect(reminder?.name).toBe('reminder');

        const dispatcher = await prisma.user.findUniqueOrThrow({
            where: { id: yard.dispatcher.userId },
        });
        const waiting = await getQueue('emails').getWaiting();
        const confirmation = waiting.find((job) => job.data.to === dispatcher.email);

        expect(confirmation?.data.template).toBe('booking-confirmation');
        expect(confirmation?.data.data.appointmentUrl).toBe(carrierAppointmentUrl(appointmentId));
    });
});

describe('no-show check', () => {
    it('marks a missed truck once, posts one fee journal and queues one fee email', async () => {
        const yard = await createBookingYard();
        const appointmentId = await seedBooking(yard, dryDoor(yard, 0), -20 * 60);
        const data = { appointmentId, startMs: await startMsOf(appointmentId) };

        const first = await runNoShowCheck(data);
        const retried = await runNoShowCheck(data);

        expect(first).toMatch(/^marked no-show/);
        expect(retried).toMatch(/^skipped/);
        expect(await statusOf(appointmentId)).toBe('NO_SHOW');

        // One balanced journal: receivable debit and no-show revenue credit, 1,500 rupees each.
        const lines = await ledgerLinesOf(appointmentId);
        expect(lines).toHaveLength(2);
        expect(lines.every((line) => line.amountPaise === 150_000)).toBe(true);

        const source = noShowFeeEmailSource(appointmentId);
        const feeEmail = await getQueue('emails').getJob(
            emailJobId(source, yard.dispatcher.userId),
        );
        expect(feeEmail?.data.template).toBe('appointment-fee');
        expect(feeEmail?.data.data.feeType).toBe('NO_SHOW');
        expect(feeEmail?.data.data.balancesUrl).toBe(carrierMoneyUrl());
    });

    it('leaves a truck that already checked in alone', async () => {
        const yard = await createBookingYard();
        const appointmentId = await seedBooking(yard, dryDoor(yard, 0), -20 * 60, 'CHECKED_IN');

        const result = await runNoShowCheck({
            appointmentId,
            startMs: await startMsOf(appointmentId),
        });

        expect(result).toMatch(/^skipped/);
        expect(await statusOf(appointmentId)).toBe('CHECKED_IN');
        expect(await ledgerLinesOf(appointmentId)).toHaveLength(0);
    });

    it('throws when it fires early and skips a timer from before a reschedule', async () => {
        const yard = await createBookingYard();
        const appointmentId = await seedBooking(yard, dryDoor(yard, 0), 10 * 60);
        const startMs = await startMsOf(appointmentId);

        await expect(runNoShowCheck({ appointmentId, startMs })).rejects.toThrow(
            /before the grace period ended/,
        );
        await expect(
            runNoShowCheck({ appointmentId, startMs: startMs - 60 * 60 * 1000 }),
        ).resolves.toBe('skipped: booking was rescheduled');
        expect(await statusOf(appointmentId)).toBe('CONFIRMED');
    });
});

describe('no-show sweeper', () => {
    // Generous timeout: the sweep also processes due bookings left behind by other test files.
    it('sweeps due bookings and never charges twice', { timeout: 30_000 }, async () => {
        const yard = await createBookingYard();
        const missedOne = await seedBooking(yard, dryDoor(yard, 0), -40 * 60);
        const missedTwo = await seedBooking(yard, dryDoor(yard, 1), -20 * 60);
        const upcoming = await seedBooking(yard, dryDoor(yard, 0), 60 * 60);

        // Other test files may leave due bookings too, so this counts at least ours.
        expect(await sweepMissedNoShows()).toBeGreaterThanOrEqual(2);
        expect(await statusOf(missedOne)).toBe('NO_SHOW');
        expect(await statusOf(missedTwo)).toBe('NO_SHOW');
        expect(await statusOf(upcoming)).toBe('CONFIRMED');

        await sweepMissedNoShows();
        expect(await ledgerLinesOf(missedOne)).toHaveLength(2);
        expect(await ledgerLinesOf(upcoming)).toHaveLength(0);
    });
});

describe('dead-letter queue', () => {
    it('copies a job only after its final attempt fails', { timeout: 15_000 }, async () => {
        const queueName = `test-dlq-${newId()}`;
        const connection = createWorkerConnection();
        const queue = new Queue(queueName, { connection });
        const worker = new Worker(
            queueName,
            async (job: Job) => {
                if (job.data.kind === 'permanent') {
                    throw new UnrecoverableError('550 mailbox unavailable');
                }

                throw new Error('SMTP timeout');
            },
            { connection },
        );
        attachDeadLetter(worker);

        try {
            const permanent = await queue.add('send', { kind: 'permanent' }, { attempts: 5 });
            const transient = await queue.add(
                'send',
                { kind: 'transient' },
                { attempts: 2, backoff: { type: 'fixed', delay: 50 } },
            );

            const deadLetter = getQueue('dead-letter');
            const permanentCopy = await waitForJob(
                deadLetter,
                deadLetterJobId(queueName, String(permanent.id)),
            );
            const transientCopy = await waitForJob(
                deadLetter,
                deadLetterJobId(queueName, String(transient.id)),
            );

            // UnrecoverableError skips the 4 remaining attempts; the transient one used both.
            expect(permanentCopy.data).toMatchObject({
                queue: queueName,
                jobName: 'send',
                data: { kind: 'permanent' },
                failedReason: '550 mailbox unavailable',
                attemptsMade: 1,
            });
            expect(transientCopy.data).toMatchObject({
                failedReason: 'SMTP timeout',
                attemptsMade: 2,
            });

            await permanentCopy.remove();
            await transientCopy.remove();
        } finally {
            await worker.close();
            await queue.obliterate({ force: true });
            await queue.close();
            await closeConnection(connection);
        }
    });
});
