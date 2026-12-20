import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { UnrecoverableError } from 'bullmq';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { webhookJobId } from '../../src/infra/queue/job-ids.js';
import { getQueue } from '../../src/infra/queue/queues.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import { queueAppointmentWebhooks } from '../../src/modules/billing/webhooks.service.js';
import { runWebhookDelivery } from '../../src/modules/billing/webhooks.worker.js';
import { createLogger } from '../../src/shared/logger.js';
import { createBookingYard, type BookingYard, type Member } from '../helpers/booking-fixtures.js';
import { seedCharge } from '../helpers/payment-fixtures.js';

interface Received {
    headers: IncomingHttpHeaders;
    body: string;
}

interface Receiver {
    url: string;
    port: number;
    received: Received[];
}

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

const servers: Server[] = [];

beforeAll(async () => {
    await redis.connect();
});

afterEach(async () => {
    for (const server of servers.splice(0)) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

afterAll(async () => {
    await getQueue('webhooks-out').obliterate({ force: true });
    await closeRedis();
});

/** A local HTTP receiver on 127.0.0.1, allowed only because tests do not run as production. */
const startReceiver = async (status = 204): Promise<Receiver> => {
    const received: Received[] = [];
    const server = createServer((req, res) => {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (chunk: string) => {
            body += chunk;
        });
        req.on('end', () => {
            received.push({ headers: req.headers, body });
            res.writeHead(status).end();
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);

    const port = (server.address() as AddressInfo).port;
    return { url: `http://127.0.0.1:${port}/hooks/baypulse`, port, received };
};

const putEndpoint = (member: Member, url: string) => {
    return request(app)
        .put('/api/v1/webhook-endpoint')
        .set('Authorization', member.bearer)
        .send({ url });
};

const deleteEndpoint = (member: Member) => {
    return request(app).delete('/api/v1/webhook-endpoint').set('Authorization', member.bearer);
};

/** A completed appointment (seedCharge writes its COMPLETED event) and that event's id. */
const completedEvent = async (yard: BookingYard) => {
    const appointmentId = await seedCharge(yard, 10_000);
    const event = await prisma.appointmentEvent.findFirstOrThrow({
        where: { appointmentId, eventType: 'COMPLETED' },
        select: { id: true },
    });

    return { appointmentId, eventId: event.id };
};

const expectedSignature = (secret: string, received: Received): string => {
    const timestamp = String(received.headers['x-baypulse-timestamp']);
    const digest = createHmac('sha256', secret)
        .update(`${timestamp}.${received.body}`)
        .digest('hex');

    return `sha256=${digest}`;
};

describe('webhook endpoint', () => {
    it('answers 402 to Free operators and 403 to other roles', async () => {
        const free = await createBookingYard();
        const pro = await createBookingYard({ pro: true });

        const put = await putEndpoint(free.admin, 'https://tms.example.com/hooks');
        const remove = await deleteEndpoint(free.admin);
        const dispatcher = await putEndpoint(pro.dispatcher, 'https://tms.example.com/hooks');

        expect(put.status).toBe(402);
        expect(put.body.error.code).toBe('PRO_PLAN_REQUIRED');
        expect(remove.status).toBe(402);
        expect(dispatcher.status).toBe(403);
    });

    it('refuses the metadata service and private networks with 400', async () => {
        const yard = await createBookingYard({ pro: true });

        for (const url of [
            'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
            'http://10.0.0.5/hooks',
            'http://[::ffff:169.254.169.254]/latest/meta-data/',
        ]) {
            const response = await putEndpoint(yard.admin, url);

            expect(response.status).toBe(400);
            expect(response.body.error.code).toBe('VALIDATION_FAILED');
            expect(response.body.error.details.issues[0].path).toBe('url');
        }

        const organization = await prisma.organization.findUniqueOrThrow({
            where: { id: yard.operatorId },
        });
        expect(organization.webhookUrl).toBeNull();
    });

    it('stores only the encrypted secret and never shows it again', async () => {
        const yard = await createBookingYard({ pro: true });
        const receiver = await startReceiver();

        const saved = await putEndpoint(yard.admin, receiver.url);
        const secret = saved.body.data.secret as string;

        expect(saved.status).toBe(200);
        expect(saved.headers['cache-control']).toBe('no-store');
        expect(saved.body.data.url).toBe(receiver.url);
        expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);

        const organization = await prisma.organization.findUniqueOrThrow({
            where: { id: yard.operatorId },
        });
        expect(organization.webhookSecretEnc?.startsWith('v1.')).toBe(true);
        expect(organization.webhookSecretEnc).not.toContain(secret);

        const subscription = await request(app)
            .get('/api/v1/billing/subscription')
            .set('Authorization', yard.admin.bearer);
        expect(subscription.body.data.webhookEndpoint).toEqual({
            url: receiver.url,
            hasSecret: true,
        });
        expect(JSON.stringify(subscription.body)).not.toContain(secret);
    });
});

describe('outbound delivery', () => {
    it('queues a completed appointment and delivers it signed with the current secret', async () => {
        const yard = await createBookingYard({ pro: true });
        const receiver = await startReceiver(204);
        const first = await putEndpoint(yard.admin, receiver.url);
        // Every save rotates the secret; only the newest one may sign.
        const rotated = await putEndpoint(yard.admin, receiver.url);
        const secret = rotated.body.data.secret as string;
        expect(secret).not.toBe(first.body.data.secret);

        const { appointmentId, eventId } = await completedEvent(yard);
        await queueAppointmentWebhooks('appointment.status_changed', appointmentId);

        const job = await getQueue('webhooks-out').getJob(webhookJobId(eventId));
        expect(job?.name).toBe('deliver');
        expect(job?.opts.attempts).toBe(8);

        await expect(runWebhookDelivery({ eventId })).resolves.toBe(
            `delivered ${eventId} (HTTP 204)`,
        );

        expect(receiver.received).toHaveLength(1);
        const delivery = receiver.received[0] ?? { headers: {}, body: '{}' };

        expect(delivery.headers.host).toBe(`127.0.0.1:${receiver.port}`);
        expect(delivery.headers['x-baypulse-event-id']).toBe(eventId);
        expect(delivery.headers['x-baypulse-signature']).toBe(expectedSignature(secret, delivery));
        expect(JSON.parse(delivery.body)).toMatchObject({
            id: eventId,
            type: 'appointment.completed',
            data: { appointmentId, status: 'COMPLETED', loadReference: 'PO-PAY' },
        });
    });

    it('retries a 5xx, gives up on a 4xx and stops after the endpoint is removed', async () => {
        const yard = await createBookingYard({ pro: true });
        const { eventId } = await completedEvent(yard);

        const failing = await startReceiver(503);
        await putEndpoint(yard.admin, failing.url);
        await expect(runWebhookDelivery({ eventId })).rejects.toThrow('answered HTTP 503');

        const refusing = await startReceiver(410);
        await putEndpoint(yard.admin, refusing.url);
        await expect(runWebhookDelivery({ eventId })).rejects.toBeInstanceOf(UnrecoverableError);

        expect((await deleteEndpoint(yard.admin)).status).toBe(204);
        await expect(runWebhookDelivery({ eventId })).resolves.toBe(
            'skipped: no webhook endpoint saved',
        );
    });

    it('queues nothing for an operator without a saved endpoint', async () => {
        const yard = await createBookingYard({ pro: true });
        const { appointmentId, eventId } = await completedEvent(yard);

        await queueAppointmentWebhooks('appointment.status_changed', appointmentId);

        expect(await getQueue('webhooks-out').getJob(webhookJobId(eventId))).toBeUndefined();
    });
});
