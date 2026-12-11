import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import '../../src/shared/bigint-json.js';
import { createApp } from '../../src/app.js';
import { closeSubscriber, redisChannel, subscriber } from '../../src/infra/redis/pubsub.js';
import { closeRedis, redis } from '../../src/infra/redis/redis-client.js';
import {
    openStreamCount,
    stopAcceptingStreams,
    ticketKey,
} from '../../src/modules/stream/stream.service.js';
import type { StreamTicketBody } from '../../src/modules/stream/stream.validation.js';
import { createLogger } from '../../src/shared/logger.js';
import {
    bookingBody,
    createBookingYard,
    localDay,
    postBooking,
    slotAt,
    type Member,
} from '../helpers/booking-fixtures.js';
import { waitFor } from '../helpers/redis-fixtures.js';
import { openSseClient, type SseClient } from '../helpers/stream-fixtures.js';

interface AppointmentChange {
    type: string;
    appointment: { id: string; status: string; checkedInAt: string | null };
}

const app = createApp({
    logger: createLogger('test'),
    readiness: { isDraining: () => false, checks: {} },
});

// supertest starts a throwaway server per request; a stream needs one that stays up.
let server: Server;
let baseUrl = '';

beforeAll(async () => {
    await redis.connect();
    await subscriber.connect();

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeSubscriber();
    await closeRedis();
});

const requestTicket = (member: Member, body: StreamTicketBody) => {
    return request(app)
        .post('/api/v1/stream/ticket')
        .set('Authorization', member.bearer)
        .send(body);
};

const ticketFor = async (member: Member, body: StreamTicketBody): Promise<string> => {
    const response = await requestTicket(member, body);

    expect(response.status).toBe(201);
    return response.body.data.ticket as string;
};

const yardPath = (facilityId: string, ticket: string): string => {
    return `/api/v1/stream/facilities/${facilityId}?ticket=${ticket}`;
};

/** A clerk's Live Yard Board stream, already past its `ready` frame. */
const openYardStream = async (clerk: Member, facilityId: string): Promise<SseClient> => {
    const ticket = await ticketFor(clerk, { channel: 'yard', facilityId });
    const stream = await openSseClient(`${baseUrl}${yardPath(facilityId, ticket)}`);

    await stream.nextEvent('ready');
    return stream;
};

describe('POST /api/v1/stream/ticket', () => {
    it('stores a 30-second ticket bound to the caller and one channel', async () => {
        const yard = await createBookingYard();

        const ticket = await ticketFor(yard.clerk, {
            channel: 'yard',
            facilityId: yard.facilityId,
        });
        const stored = await redis.get(ticketKey(ticket));
        const ttl = await redis.ttl(ticketKey(ticket));

        expect(JSON.parse(stored ?? '{}')).toEqual({
            userId: yard.clerk.userId,
            orgId: yard.operatorId,
            role: 'GATE_CLERK',
            channel: `yard:${yard.facilityId}`,
        });
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(30);
    });

    it("answers 404 for another operator's facility and 403 for a carrier on the yard", async () => {
        const yard = await createBookingYard();
        const otherYard = await createBookingYard();
        const facilityId = yard.facilityId;

        const crossTenant = await requestTicket(otherYard.admin, { channel: 'yard', facilityId });
        const carrierOnYard = await requestTicket(yard.dispatcher, { channel: 'yard', facilityId });
        const carrierOnGrid = await requestTicket(yard.dispatcher, {
            channel: 'availability',
            facilityId,
        });

        expect(crossTenant.status).toBe(404);
        expect(crossTenant.body.error.code).toBe('NOT_FOUND');
        expect(carrierOnYard.status).toBe(403);
        expect(carrierOnYard.body.error.code).toBe('FORBIDDEN');
        expect(carrierOnGrid.status).toBe(201);
    });
});

describe('GET /api/v1/stream/*', () => {
    it('opens a stream once per ticket and refuses the replay', async () => {
        const yard = await createBookingYard();
        const ticket = await ticketFor(yard.clerk, {
            channel: 'yard',
            facilityId: yard.facilityId,
        });
        const path = yardPath(yard.facilityId, ticket);

        const stream = await openSseClient(`${baseUrl}${path}`);
        const ready = await stream.nextEvent('ready');
        const replay = await request(app).get(path);
        stream.close();

        expect(stream.status).toBe(200);
        expect(stream.contentType).toContain('text/event-stream');
        expect(ready).toEqual({ type: 'ready', channel: `yard:${yard.facilityId}` });
        expect(replay.status).toBe(401);
        expect(replay.body.error.code).toBe('UNAUTHENTICATED');
        expect(await redis.exists(ticketKey(ticket))).toBe(0);
    });

    it('refuses a ticket on any stream other than the one it was issued for', async () => {
        const yard = await createBookingYard();
        const otherYard = await createBookingYard();
        const yardTicket = () => {
            return ticketFor(yard.clerk, { channel: 'yard', facilityId: yard.facilityId });
        };

        const gridPath = `/api/v1/stream/availability/${yard.facilityId}`;
        const asGrid = await request(app).get(`${gridPath}?ticket=${await yardTicket()}`);
        const asOtherYard = await request(app).get(
            yardPath(otherYard.facilityId, await yardTicket()),
        );
        const asOrg = await request(app).get(`/api/v1/stream/org?ticket=${await yardTicket()}`);

        for (const response of [asGrid, asOtherYard, asOrg]) {
            expect(response.status).toBe(403);
            expect(response.body.error.code).toBe('FORBIDDEN');
        }
    });

    it('delivers a committed booking to the yard, availability and carrier streams', async () => {
        const yard = await createBookingYard();
        const facilityId = yard.facilityId;
        const gridTicket = await ticketFor(yard.dispatcher, {
            channel: 'availability',
            facilityId,
        });
        const orgTicket = await ticketFor(yard.dispatcher, { channel: 'org' });

        const yardStream = await openYardStream(yard.clerk, facilityId);
        const gridStream = await openSseClient(
            `${baseUrl}/api/v1/stream/availability/${facilityId}?ticket=${gridTicket}`,
        );
        const orgStream = await openSseClient(`${baseUrl}/api/v1/stream/org?ticket=${orgTicket}`);
        await gridStream.nextEvent('ready');
        await orgStream.nextEvent('ready');

        // Test runs publish under their own prefix, never into a running dev server's channels.
        const yardRedisChannel = redisChannel(`yard:${facilityId}`);
        const numsub = (await redis.pubsub('NUMSUB', yardRedisChannel)) as [string, number];

        const booked = await postBooking(app, yard, bookingBody(slotAt(yard.timezone, 1, '10:00')));
        expect(booked.status).toBe(201);

        const created = (await yardStream.nextEvent('appointment.created')) as AppointmentChange;
        const gridChange = await gridStream.nextEvent('availability.changed');
        const carrierView = (await orgStream.nextEvent('appointment.created')) as AppointmentChange;

        for (const stream of [yardStream, gridStream, orgStream]) {
            stream.close();
        }

        expect(yardRedisChannel).toBe(`test:yard:${facilityId}`);
        expect(numsub[1]).toBe(1);
        expect(created.appointment).toMatchObject({
            id: booked.body.data.id,
            status: 'CONFIRMED',
            checkedInAt: null,
        });
        expect(gridChange).toEqual({
            type: 'availability.changed',
            facilityId,
            date: localDay(yard.timezone, 1),
            doorType: 'DRY',
        });
        expect(carrierView.appointment.id).toBe(booked.body.data.id);
        await waitFor(() => openStreamCount() === 0);
    });

    it('ends every stream when the subscriber connection drops, so clients resync', async () => {
        const yard = await createBookingYard();
        const stream = await openYardStream(yard.clerk, yard.facilityId);

        subscriber.disconnect();
        const goodbye = await stream.nextFrame();
        await subscriber.connect();

        expect(goodbye?.retry).toBe(3000);
        expect(await stream.nextFrame()).toBeNull();
    });

    // Last in this file: a server that stopped accepting streams never accepts them again.
    it('ends open streams with retry: 3000 on shutdown and refuses new ones', async () => {
        const yard = await createBookingYard();
        await waitFor(() => openStreamCount() === 0);
        const stream = await openYardStream(yard.clerk, yard.facilityId);

        const ended = stopAcceptingStreams();
        const goodbye = await stream.nextFrame();
        const afterGoodbye = await stream.nextFrame();
        const lateTicket = await ticketFor(yard.clerk, {
            channel: 'yard',
            facilityId: yard.facilityId,
        });
        const late = await request(app).get(yardPath(yard.facilityId, lateTicket));

        expect(ended).toBe(1);
        expect(goodbye?.retry).toBe(3000);
        expect(afterGoodbye).toBeNull();
        expect(late.status).toBe(503);
        expect(late.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
        // Refused before it was spent, so the browser can still use it on a healthy server.
        expect(await redis.exists(ticketKey(lateTicket))).toBe(1);
    });
});
