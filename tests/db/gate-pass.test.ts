import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { UserRole } from '../../src/generated/prisma/enums.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { gatePassJobId } from '../../src/infra/queue/job-ids.js';
import { getQueue } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { deleteObject, ensureBucket, objectExists } from '../../src/infra/storage/s3-client.js';
import { gatePassObjectKey } from '../../src/modules/documents/document-keys.js';
import { findLatestGatePassEventId } from '../../src/modules/documents/documents.service.js';
import { runGatePassJob } from '../../src/modules/documents/documents.worker.js';
import { signAccessToken } from '../../src/modules/identity/token.service.js';
import { createLogger } from '../../src/shared/logger.js';
import { uniqueEmail } from '../helpers/db-fixtures.js';
import {
    bookingBody,
    createBookingYard,
    postBooking,
    postCancel,
    postReschedule,
    slotAt,
    type BookingYard,
} from '../helpers/booking-fixtures.js';

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

// Every PDF this file uploads, deleted from Floci at the end so reruns start clean.
const storedKeys: string[] = [];

beforeAll(async () => {
    await redis.connect();
    await ensureBucket();
});

afterAll(async () => {
    for (const key of storedKeys) {
        await deleteObject(key);
    }

    // Test Redis (database 1) only: drops the render jobs this file and its bookings queued.
    await getQueue('documents').obliterate({ force: true });
    await closeRedis();
});

const getGatePass = (bearer: string, appointmentId: string) => {
    return request(app)
        .get(`/api/v1/appointments/${appointmentId}/gate-pass`)
        .set('Authorization', bearer);
};

// Day 4 stays clear of any late-cancel window, so the carrier may still reschedule or cancel.
const bookOne = async (yard: BookingYard, clockTime = '10:00'): Promise<string> => {
    const startsAt = slotAt(yard.timezone, 4, clockTime);
    const response = await postBooking(app, yard, bookingBody(startsAt));

    expect(response.status).toBe(201);
    return response.body.data.id;
};

const currentEventId = async (appointmentId: string): Promise<string> => {
    const eventId = await findLatestGatePassEventId(appointmentId);

    if (eventId === null) {
        throw new Error(`Appointment ${appointmentId} has no gate pass event`);
    }

    return eventId;
};

/** Plays the worker's part for the current pass and remembers the key for cleanup. */
const renderCurrentPass = async (appointmentId: string) => {
    const eventId = await currentEventId(appointmentId);
    const key = gatePassObjectKey(appointmentId, eventId);
    storedKeys.push(key);

    const result = await runGatePassJob({ appointmentId, eventId });
    return { eventId, key, result };
};

const platformAdminBearer = async (): Promise<string> => {
    const user = await prisma.user.create({
        data: {
            email: uniqueEmail(),
            displayName: 'Platform Admin',
            role: UserRole.PLATFORM_ADMIN,
            emailVerifiedAt: new Date(),
        },
    });
    const token = await signAccessToken({
        userId: user.id,
        role: UserRole.PLATFORM_ADMIN,
        orgId: null,
    });

    return `Bearer ${token}`;
};

describe('gate pass download', () => {
    it('answers 202 and queues one render while the PDF is missing', async () => {
        const yard = await createBookingYard();
        const appointmentId = await bookOne(yard);
        const eventId = await currentEventId(appointmentId);
        const documents = getQueue('documents');

        // The booking already queued its render after COMMIT; remove it to prove the self-heal.
        const queuedByBooking = await documents.getJob(gatePassJobId(eventId));
        expect(queuedByBooking?.data).toEqual({ appointmentId, eventId });
        await queuedByBooking?.remove();

        const response = await getGatePass(yard.dispatcher.bearer, appointmentId);

        expect(response.status).toBe(202);
        expect(response.body.data).toEqual({ status: 'GENERATING' });

        const requeued = await documents.getJob(gatePassJobId(eventId));
        expect(requeued?.name).toBe('gate-pass');
        expect(requeued?.data).toEqual({ appointmentId, eventId });

        // A second click while the job waits adds nothing: BullMQ keeps the original job.
        const again = await getGatePass(yard.dispatcher.bearer, appointmentId);
        expect(again.status).toBe(202);
        expect((await documents.getJob(gatePassJobId(eventId)))?.timestamp).toBe(
            requeued?.timestamp,
        );
    });

    it('uploads the rendered PDF and serves a link the browser can download', async () => {
        const yard = await createBookingYard();
        const appointmentId = await bookOne(yard);
        const { key, result } = await renderCurrentPass(appointmentId);

        expect(result).toBe(`uploaded ${key}`);
        expect(await objectExists(key)).toBe(true);

        for (const member of [yard.dispatcher, yard.admin, yard.clerk]) {
            const response = await getGatePass(member.bearer, appointmentId);
            expect(response.status).toBe(200);
            expect(response.body.data.expiresIn).toBe(900);
        }

        const response = await getGatePass(yard.clerk.bearer, appointmentId);
        const link = new URL(response.body.data.url);
        const publicEndpoint = new URL(String(env.S3_PUBLIC_ENDPOINT ?? env.AWS_ENDPOINT_URL));

        expect(link.host).toBe(publicEndpoint.host);
        expect(link.pathname).toBe(`/${env.S3_BUCKET}/${key}`);
        expect(link.searchParams.has('x-amz-checksum-mode')).toBe(false);

        // A real HTTP download with no AWS credentials: the signature is the only permission.
        const download = await fetch(link);
        const bytes = Buffer.from(await download.arrayBuffer());

        expect(download.status).toBe(200);
        expect(download.headers.get('content-type')).toMatch(/^application\/pdf/);
        expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    it('issues a new version after a reschedule and never serves the old one', async () => {
        const yard = await createBookingYard();
        const appointmentId = await bookOne(yard);
        const first = await renderCurrentPass(appointmentId);

        const before = await getGatePass(yard.dispatcher.bearer, appointmentId);
        expect(before.status).toBe(200);
        expect(new URL(before.body.data.url).pathname).toContain(first.eventId);

        const moved = await postReschedule(app, yard.dispatcher, appointmentId, {
            startsAt: slotAt(yard.timezone, 4, '12:00'),
            slotCount: 1,
        });
        expect(moved.status).toBe(200);

        const secondEventId = await currentEventId(appointmentId);
        expect(secondEventId).not.toBe(first.eventId);

        // The old PDF still sits in storage, but the new event's key is the only one looked up.
        const pending = await getGatePass(yard.dispatcher.bearer, appointmentId);
        expect(pending.status).toBe(202);

        // A worker that picks up the old job late uploads nothing stale.
        await expect(runGatePassJob({ appointmentId, eventId: first.eventId })).resolves.toBe(
            'skipped: a newer gate pass replaced this one',
        );

        const second = await renderCurrentPass(appointmentId);
        const after = await getGatePass(yard.dispatcher.bearer, appointmentId);
        const path = new URL(after.body.data.url).pathname;

        expect(second.eventId).toBe(secondEventId);
        expect(after.status).toBe(200);
        expect(path).toContain(second.eventId);
        expect(path).not.toContain(first.eventId);
    });

    it('refuses a cancelled booking with 409 and renders nothing for it', async () => {
        const yard = await createBookingYard();
        const appointmentId = await bookOne(yard);
        const eventId = await currentEventId(appointmentId);

        const cancelled = await postCancel(app, yard.dispatcher, appointmentId);
        expect(cancelled.status).toBe(200);

        const response = await getGatePass(yard.dispatcher.bearer, appointmentId);
        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('INVALID_STATE');
        expect(response.body.error.details.status).toBe('CANCELLED');

        await expect(runGatePassJob({ appointmentId, eventId })).resolves.toBe(
            'skipped: appointment is CANCELLED',
        );
        expect(await objectExists(gatePassObjectKey(appointmentId, eventId))).toBe(false);
    });

    it('hides the pass from other tenants and refuses other roles', async () => {
        const yard = await createBookingYard();
        const otherYard = await createBookingYard();
        const appointmentId = await bookOne(yard);

        const otherCarrier = await getGatePass(otherYard.dispatcher.bearer, appointmentId);
        const otherOperator = await getGatePass(otherYard.admin.bearer, appointmentId);
        const platformAdmin = await getGatePass(await platformAdminBearer(), appointmentId);

        // Cross-tenant ids answer exactly like unknown ids, so existence never leaks.
        expect(otherCarrier.status).toBe(404);
        expect(otherOperator.status).toBe(404);
        expect(platformAdmin.status).toBe(403);
    });
});
