import { EventEmitter } from 'node:events';

import type { Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MessageListener } from '../../src/infra/redis/pubsub.js';
import {
    KEEP_ALIVE_MS,
    MAX_STREAM_AGE_MS,
    openStream,
    openStreamCount,
} from '../../src/modules/stream/stream.service.js';
import { newId } from '../../src/shared/ids.js';

const facilityId = newId();
const channel = `yard:${facilityId}`;

const pubsub = vi.hoisted(() => ({
    subscribeChannel: vi.fn(async (_channel: string, _listener: unknown) => undefined),
    unsubscribeChannel: vi.fn(async () => undefined),
    onSubscriberLost: vi.fn(),
}));

const tickets = vi.hoisted(() => ({ getdel: vi.fn() }));

vi.mock('../../src/infra/redis/pubsub.js', () => pubsub);
vi.mock('../../src/infra/redis/redis-client.js', () => ({ redis: tickets }));

/** The parts of a ServerResponse a stream uses, with a client that can stop reading. */
class FakeResponse extends EventEmitter {
    destroyed = false;
    writableEnded = false;
    writableLength = 0;
    chunks: string[] = [];

    status(): this {
        return this;
    }

    set(): this {
        return this;
    }

    flushHeaders(): void {}

    write(chunk: string): boolean {
        if (this.writableEnded) {
            throw new Error('write after end');
        }

        this.chunks.push(chunk);
        return true;
    }

    // Like a real response, end() closes only once everything buffered has been read.
    end(chunk: string): this {
        this.chunks.push(chunk);
        this.writableEnded = true;

        if (this.writableLength === 0) {
            this.destroy();
        }

        return this;
    }

    destroy(): this {
        this.destroyed = true;
        this.emit('close');
        return this;
    }
}

const open = async (res: FakeResponse): Promise<void> => {
    await openStream(res as unknown as Response, { kind: 'yard', facilityId }, 'ticket');
};

const publish = (): void => {
    const listener = pubsub.subscribeChannel.mock.calls.at(-1)?.[1] as MessageListener;
    listener(JSON.stringify({ type: 'appointment.created' }));
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    const claims = { userId: newId(), orgId: newId(), role: 'GATE_CLERK', channel };
    tickets.getdel.mockResolvedValue(JSON.stringify(claims));
});

afterEach(() => {
    vi.useRealTimers();
});

describe('stream lifetime', () => {
    it('ends after 15 minutes with a reconnect hint and releases the channel', async () => {
        const res = new FakeResponse();
        await open(res);

        vi.advanceTimersByTime(MAX_STREAM_AGE_MS - 1);
        expect(res.writableEnded).toBe(false);
        vi.advanceTimersByTime(1);

        expect(MAX_STREAM_AGE_MS).toBe(900_000);
        expect(res.writableEnded).toBe(true);
        expect(res.chunks.at(-1)).toBe('retry: 3000\n\n');
        expect(openStreamCount()).toBe(0);
        expect(pubsub.unsubscribeChannel).toHaveBeenCalledOnce();
    });

    it('leaves no timer behind when the client disconnects first', async () => {
        const res = new FakeResponse();
        await open(res);

        res.destroy();

        expect(vi.getTimerCount()).toBe(0);
        expect(openStreamCount()).toBe(0);
    });
});

describe('slow and departed clients', () => {
    it('destroys the socket of a client that stopped reading, then ignores later events', async () => {
        const res = new FakeResponse();
        await open(res);
        const written = res.chunks.length;

        res.writableLength = 1_000_001;
        publish();
        publish();

        expect(res.destroyed).toBe(true);
        expect(res.chunks).toHaveLength(written);
        expect(openStreamCount()).toBe(0);
    });

    it('writes nothing after end() while a slow client still holds the socket open', async () => {
        const res = new FakeResponse();
        await open(res);
        res.writableLength = 500;

        vi.advanceTimersByTime(MAX_STREAM_AGE_MS);
        const written = res.chunks.length;

        expect(res.destroyed).toBe(false);
        expect(() => publish()).not.toThrow();
        expect(() => vi.advanceTimersByTime(KEEP_ALIVE_MS)).not.toThrow();
        expect(res.chunks).toHaveLength(written);
        res.destroy();
    });

    it('never subscribes for a client that left while its ticket was redeemed', async () => {
        const res = new FakeResponse();
        res.destroy();

        await open(res);

        expect(pubsub.subscribeChannel).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        expect(openStreamCount()).toBe(0);
    });
});
