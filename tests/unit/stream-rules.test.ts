import { describe, expect, it } from 'vitest';

import { formatSseEvent, SSE_KEEP_ALIVE, sseRetry } from '../../src/http/sse.js';
import {
    expectedChannel,
    newStreamTicket,
    type TicketClaims,
} from '../../src/modules/stream/stream.service.js';
import {
    streamQuerySchema,
    streamTicketBodySchema,
} from '../../src/modules/stream/stream.validation.js';
import { newId } from '../../src/shared/ids.js';

const facilityId = newId();
const otherFacilityId = newId();
const orgId = newId();

const claimsFor = (channel: string, claimOrgId: string | null = orgId): TicketClaims => {
    return { userId: newId(), orgId: claimOrgId, role: 'GATE_CLERK', channel };
};

const isValidTicketRequest = (body: unknown): boolean => {
    return streamTicketBodySchema.safeParse(body).success;
};

describe('stream ticket request', () => {
    it('accepts a facility channel with its id and the org channel without one', () => {
        expect(isValidTicketRequest({ channel: 'yard', facilityId })).toBe(true);
        expect(isValidTicketRequest({ channel: 'availability', facilityId })).toBe(true);
        expect(isValidTicketRequest({ channel: 'org' })).toBe(true);
    });

    it('rejects a missing or malformed id, an org channel with an id, or another channel', () => {
        const invalid = [
            { channel: 'yard' },
            { channel: 'availability', facilityId: 'not-a-uuid' },
            { channel: 'org', facilityId },
            { channel: 'ledger', facilityId },
        ];

        for (const body of invalid) {
            expect(isValidTicketRequest(body)).toBe(false);
        }
    });
});

describe('stream ticket format', () => {
    it('issues 43-character URL-safe tickets that the stream routes accept', () => {
        const tickets = new Set<string>();

        for (let index = 0; index < 50; index += 1) {
            const ticket = newStreamTicket();

            expect(streamQuerySchema.safeParse({ ticket }).success).toBe(true);
            tickets.add(ticket);
        }

        expect(tickets.size).toBe(50);
    });

    it('refuses a malformed ticket or an extra query value before Redis is asked', () => {
        const malformed = ['short', `${newStreamTicket()}=`, 'a'.repeat(42) + '+'];

        for (const ticket of malformed) {
            expect(streamQuerySchema.safeParse({ ticket }).success).toBe(false);
        }

        const extra = streamQuerySchema.safeParse({ ticket: newStreamTicket(), since: '5' });
        expect(extra.success).toBe(false);
    });
});

describe('ticket-to-route matching', () => {
    it('opens only the exact channel the ticket was issued for', () => {
        const claims = claimsFor(`yard:${facilityId}`);

        const yard = expectedChannel({ kind: 'yard', facilityId }, claims);
        const availability = expectedChannel({ kind: 'availability', facilityId }, claims);
        const otherYard = expectedChannel({ kind: 'yard', facilityId: otherFacilityId }, claims);

        expect(yard).toBe(claims.channel);
        expect(availability).not.toBe(claims.channel);
        expect(otherYard).not.toBe(claims.channel);
    });

    it('serves the organization stream of the ticket holder only', () => {
        expect(expectedChannel({ kind: 'org' }, claimsFor(`org:${orgId}`))).toBe(`org:${orgId}`);
        expect(expectedChannel({ kind: 'org' }, claimsFor('org:anything', null))).toBeNull();
    });
});

describe('SSE frames', () => {
    it('names the event and ends it with a blank line', () => {
        const frame = formatSseEvent('appointment.created', '{"type":"appointment.created"}');

        expect(frame).toBe('event: appointment.created\ndata: {"type":"appointment.created"}\n\n');
    });

    it('keeps a JSON payload on one data line even when a value contains a newline', () => {
        const json = JSON.stringify({ type: 'appointment.created', note: 'line one\nline two' });
        const frame = formatSseEvent('appointment.created', json);

        expect(frame.match(/^data: /gm)).toHaveLength(1);
    });

    it('gives every line of a multi-line payload its own data prefix', () => {
        const frame = formatSseEvent('note', 'first\nsecond');

        expect(frame).toBe('event: note\ndata: first\ndata: second\n\n');
    });

    it('sends keep-alives as comments and the reconnect hint as a retry field', () => {
        expect(SSE_KEEP_ALIVE).toBe(': keep-alive\n\n');
        expect(sseRetry(3_000)).toBe('retry: 3000\n\n');
    });
});
