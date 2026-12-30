import { randomBytes } from 'node:crypto';

import type { Response } from 'express';
import { z } from 'zod';

import { UserRole } from '../../generated/prisma/enums.js';
import { formatSseEvent, SSE_HEADERS, SSE_KEEP_ALIVE, sseRetry } from '../../http/sse.js';
import {
    onSubscriberLost,
    subscribeChannel,
    unsubscribeChannel,
    type MessageListener,
} from '../../infra/redis/pubsub.js';
import { redis } from '../../infra/redis/redis-client.js';
import { AppError, resourceNotFound } from '../../shared/app-error.js';
import { createLogger } from '../../shared/logger.js';
import { assertAvailabilityAccess } from '../facilities/availability.service.js';
import { findOperatorOrgId } from '../facilities/facilities.service.js';
import { assertTenantAccess } from '../identity/auth.middleware.js';
import type { AccessClaims } from '../identity/token.service.js';
import { availabilityChannel, orgChannel, yardChannel } from './stream-events.js';
import {
    STREAM_TICKET_TTL_SECONDS,
    type StreamTicket,
    type StreamTicketBody,
} from './stream.validation.js';

/** The stream a GET route serves; the organization stream is always the holder's own. */
export type StreamRoute =
    | { kind: 'yard'; facilityId: string }
    | { kind: 'availability'; facilityId: string }
    | { kind: 'org' };

/** What a ticket remembers: who asked for it, and the one channel it opens. */
export interface TicketClaims {
    userId: string;
    orgId: string | null;
    role: UserRole | null;
    channel: string;
}

interface OpenStream {
    res: Response;
    channel: string;
    listener: MessageListener;
    keepAlive: NodeJS.Timeout | null;
    maxAge: NodeJS.Timeout | null;
    started: boolean;
    closed: boolean;
}

export const KEEP_ALIVE_MS = 25_000;
export const RECONNECT_DELAY_MS = 3_000;
// Access is checked only when a ticket is issued. Ending the stream after one access-token
// lifetime makes the browser ask for a new ticket, which a removed member no longer gets.
export const MAX_STREAM_AGE_MS = 15 * 60_000;

// A client that stopped reading would grow the socket buffer without limit; past this it is
// disconnected and comes back with a fresh snapshot.
const MAX_BUFFERED_BYTES = 1_000_000;
const EVENT_TYPE_PATTERN = /^[a-z_.]+$/;

const YARD_ROLES: UserRole[] = [
    UserRole.OPERATOR_ADMIN,
    UserRole.GATE_CLERK,
    UserRole.PLATFORM_ADMIN,
];
const AVAILABILITY_ROLES: UserRole[] = [UserRole.CARRIER_DISPATCHER, ...YARD_ROLES];

const ticketClaimsSchema = z.object({
    userId: z.string(),
    orgId: z.string().nullable(),
    role: z.enum(UserRole).nullable(),
    channel: z.string(),
});

const logger = createLogger('stream');
const openStreams = new Set<OpenStream>();
let acceptingStreams = true;

export const ticketKey = (ticket: string): string => `sse_ticket:${ticket}`;

/** 256 random bits: unguessable, and base64url is URL-safe without any encoding. */
export const newStreamTicket = (): string => randomBytes(32).toString('base64url');

const forbidden = (): AppError => {
    return new AppError('FORBIDDEN', 'Your role does not allow this action', 403);
};

const liveUpdatesUnavailable = (): AppError => {
    const message = 'Live updates are unavailable right now; retry shortly';
    return new AppError('DEPENDENCY_UNAVAILABLE', message, 503);
};

const assertRole = (auth: AccessClaims, allowedRoles: UserRole[]): void => {
    if (auth.role === null || !allowedRoles.includes(auth.role)) {
        throw forbidden();
    }
};

const yardTicketChannel = async (auth: AccessClaims, facilityId: string): Promise<string> => {
    assertRole(auth, YARD_ROLES);

    const operatorOrgId = await findOperatorOrgId(facilityId);

    if (operatorOrgId === null) {
        throw resourceNotFound();
    }

    // Another operator's facility answers exactly like a missing one.
    assertTenantAccess(auth, [operatorOrgId], 'read');

    return yardChannel(facilityId);
};

const availabilityTicketChannel = async (
    auth: AccessClaims,
    facilityId: string,
): Promise<string> => {
    assertRole(auth, AVAILABILITY_ROLES);
    await assertAvailabilityAccess(auth, facilityId);

    return availabilityChannel(facilityId);
};

const orgTicketChannel = (auth: AccessClaims): string => {
    // Platform admins belong to no organization, so there is no organization stream to open.
    if (auth.orgId === null) {
        throw forbidden();
    }

    return orgChannel(auth.orgId);
};

/** Every tenant check happens here, once; the stream route only compares channels. */
const resolveTicketChannel = async (
    auth: AccessClaims,
    body: StreamTicketBody,
): Promise<string> => {
    switch (body.channel) {
        case 'yard':
            return yardTicketChannel(auth, body.facilityId);
        case 'availability':
            return availabilityTicketChannel(auth, body.facilityId);
        case 'org':
            return orgTicketChannel(auth);
    }
};

/** EventSource cannot send an Authorization header, so a Bearer token buys a short ticket. */
export const issueTicket = async (
    auth: AccessClaims,
    body: StreamTicketBody,
): Promise<StreamTicket> => {
    const channel = await resolveTicketChannel(auth, body);
    const ticket = newStreamTicket();
    const claims: TicketClaims = {
        userId: auth.userId,
        orgId: auth.orgId,
        role: auth.role,
        channel,
    };

    let stored: 'OK' | null;

    try {
        // EX bounds an abandoned ticket; NX makes "never overwrite a live ticket" explicit.
        stored = await redis.set(
            ticketKey(ticket),
            JSON.stringify(claims),
            'EX',
            STREAM_TICKET_TTL_SECONDS,
            'NX',
        );
    } catch (error) {
        logger.warn({ err: error }, 'Stream ticket not stored');
        throw liveUpdatesUnavailable();
    }

    if (stored !== 'OK') {
        throw new Error('Stream ticket collision');
    }

    return { ticket, expiresIn: STREAM_TICKET_TTL_SECONDS };
};

const parseClaims = (raw: string): TicketClaims | null => {
    try {
        const parsed = ticketClaimsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
};

/**
 * GETDEL reads and deletes in one atomic step, so of two requests racing with one ticket exactly
 * one gets the claims. GET followed by DEL would let both through.
 */
export const redeemTicket = async (ticket: string): Promise<TicketClaims | null> => {
    let raw: string | null;

    try {
        raw = await redis.getdel(ticketKey(ticket));
    } catch (error) {
        logger.warn({ err: error }, 'Stream ticket not redeemed');
        throw liveUpdatesUnavailable();
    }

    return raw === null ? null : parseClaims(raw);
};

/** The channel a stream route serves to this holder; null when there is none to serve. */
export const expectedChannel = (route: StreamRoute, claims: TicketClaims): string | null => {
    switch (route.kind) {
        case 'yard':
            return yardChannel(route.facilityId);
        case 'availability':
            return availabilityChannel(route.facilityId);
        case 'org':
            return claims.orgId === null ? null : orgChannel(claims.orgId);
    }
};

const writeFrame = (stream: OpenStream, frame: string): void => {
    const { res } = stream;

    // Writing after end() raises an uncaught error, and an ended stream can wait on a slow client.
    if (!stream.started || stream.closed || res.writableEnded || res.destroyed) {
        return;
    }

    if (res.writableLength > MAX_BUFFERED_BYTES) {
        logger.warn({ channel: stream.channel }, 'Slow stream client disconnected');
        // end() would wait for a client that is not reading, and keep its socket open.
        res.destroy();
        return;
    }

    res.write(frame);
};

const readEventType = (message: string): string | null => {
    try {
        const parsed: unknown = JSON.parse(message);

        if (typeof parsed !== 'object' || parsed === null || !('type' in parsed)) {
            return null;
        }

        const { type } = parsed;

        // The type becomes the frame's `event:` line, so it must never carry a line break.
        return typeof type === 'string' && EVENT_TYPE_PATTERN.test(type) ? type : null;
    } catch {
        return null;
    }
};

const forwardMessage = (stream: OpenStream, message: string): void => {
    const type = readEventType(message);

    if (type === null) {
        logger.warn({ channel: stream.channel }, 'Malformed live event dropped');
        return;
    }

    // The published JSON goes out as is: one parse per stream, never a re-serialization.
    writeFrame(stream, formatSseEvent(type, message));
};

/** Ends a stream on purpose: the retry line tells any EventSource when to come back. */
const endStream = (stream: OpenStream): void => {
    if (stream.res.writableEnded) {
        return;
    }

    stream.res.end(sseRetry(RECONNECT_DELAY_MS));
};

const closeStream = (stream: OpenStream): void => {
    if (stream.closed) {
        return;
    }

    stream.closed = true;
    openStreams.delete(stream);

    if (stream.keepAlive !== null) {
        clearInterval(stream.keepAlive);
    }

    if (stream.maxAge !== null) {
        clearTimeout(stream.maxAge);
    }

    unsubscribeChannel(stream.channel, stream.listener).catch((error: unknown) => {
        // The subscriber connection is down, and its subscriptions went with it.
        logger.debug({ err: error, channel: stream.channel }, 'Unsubscribe skipped');
    });
};

const startEventStream = async (res: Response, channel: string): Promise<void> => {
    // The client left while its ticket was redeemed: 'close' has fired and will not fire again.
    if (res.destroyed) {
        return;
    }

    const stream: OpenStream = {
        res,
        channel,
        listener: (message: string) => forwardMessage(stream, message),
        keepAlive: null,
        maxAge: null,
        started: false,
        closed: false,
    };

    // Registered before the await: a client that leaves mid-subscribe still releases the channel.
    res.on('close', () => closeStream(stream));

    try {
        await subscribeChannel(channel, stream.listener);
    } catch (error) {
        logger.warn({ err: error, channel }, 'Live stream could not subscribe');

        if (stream.closed) {
            return;
        }

        throw liveUpdatesUnavailable();
    }

    if (stream.closed) {
        return;
    }

    res.status(200).set(SSE_HEADERS);
    res.flushHeaders();
    stream.started = true;
    openStreams.add(stream);

    // Subscribed before this first frame: the client loads its snapshot now and misses nothing.
    writeFrame(stream, formatSseEvent('ready', JSON.stringify({ type: 'ready', channel })));
    stream.keepAlive = setInterval(() => writeFrame(stream, SSE_KEEP_ALIVE), KEEP_ALIVE_MS);
    stream.maxAge = setTimeout(() => endStream(stream), MAX_STREAM_AGE_MS);
};

/**
 * Spends the ticket and turns the response into an event stream. The shutdown check runs before
 * the ticket is spent, so a browser refused here can still use it on another server.
 */
export const openStream = async (
    res: Response,
    route: StreamRoute,
    ticket: string,
): Promise<void> => {
    if (!acceptingStreams) {
        const message = 'This server is shutting down; reconnect to keep receiving live updates';
        throw new AppError('DEPENDENCY_UNAVAILABLE', message, 503);
    }

    const claims = await redeemTicket(ticket);

    if (claims === null) {
        const message = 'The stream ticket is missing, expired or already used';
        throw new AppError('UNAUTHENTICATED', message, 401);
    }

    const channel = expectedChannel(route, claims);

    if (channel === null || channel !== claims.channel) {
        const message = 'This ticket was issued for a different stream';
        throw new AppError('FORBIDDEN', message, 403);
    }

    await startEventStream(res, channel);
};

export const openStreamCount = (): number => openStreams.size;

/** Tells every open stream to reconnect; each comes back with a fresh ticket and snapshot. */
export const endAllStreams = (): number => {
    const streams = [...openStreams];

    for (const stream of streams) {
        endStream(stream);
    }

    return streams.length;
};

/** Shutdown: refuse new streams, then end the open ones, which never finish on their own. */
export const stopAcceptingStreams = (): number => {
    acceptingStreams = false;
    return endAllStreams();
};

// Events published while the subscriber was down are gone: every stream restarts from a snapshot.
onSubscriberLost(() => {
    const ended = endAllStreams();

    if (ended > 0) {
        logger.warn({ ended }, 'Redis subscriber connection lost; streams told to reconnect');
    }
});
