import { Redis } from 'ioredis';

import { env, type Env } from '../../config/env.js';
import { createLogger } from '../../shared/logger.js';
import { redis } from './redis-client.js';

export type MessageListener = (message: string) => void;

/** The two commands the subscription registry needs; tests pass a fake connection. */
export interface SubscriberConnection {
    subscribe: (channel: string) => Promise<unknown>;
    unsubscribe: (channel: string) => Promise<unknown>;
}

interface ChannelEntry {
    listeners: Set<MessageListener>;
    subscribed: Promise<unknown>;
}

const logger = createLogger('pubsub');

/**
 * Ref-counted channel subscriptions on one connection: the first listener of a channel sends
 * SUBSCRIBE, the last one to leave sends UNSUBSCRIBE, and every message is handed to each
 * listener of its channel. A thousand open streams on one facility still cost one subscription.
 */
export class ChannelSubscriptions {
    private readonly connection: SubscriberConnection;
    private readonly entries = new Map<string, ChannelEntry>();

    constructor(connection: SubscriberConnection) {
        this.connection = connection;
    }

    /** Resolves once Redis confirmed the subscription, so no message published after it is missed. */
    async add(channel: string, listener: MessageListener): Promise<void> {
        let entry = this.entries.get(channel);

        if (entry === undefined) {
            entry = { listeners: new Set(), subscribed: this.connection.subscribe(channel) };
            this.entries.set(channel, entry);
        }

        entry.listeners.add(listener);

        try {
            // A second listener joining while the first SUBSCRIBE is in flight waits for the same reply.
            await entry.subscribed;
        } catch (error) {
            entry.listeners.delete(listener);

            // Never leave a failed entry behind: the next listener must send a fresh SUBSCRIBE.
            if (this.entries.get(channel) === entry) {
                this.entries.delete(channel);
            }

            throw error;
        }
    }

    async remove(channel: string, listener: MessageListener): Promise<void> {
        const entry = this.entries.get(channel);

        if (entry === undefined || !entry.listeners.delete(listener)) {
            return;
        }

        if (entry.listeners.size > 0) {
            return;
        }

        // Dropped before UNSUBSCRIBE is sent: a listener arriving meanwhile sends a new SUBSCRIBE,
        // and one connection keeps both commands in order.
        this.entries.delete(channel);
        await this.connection.unsubscribe(channel);
    }

    dispatch(channel: string, message: string): void {
        const entry = this.entries.get(channel);

        if (entry === undefined) {
            return;
        }

        for (const listener of entry.listeners) {
            try {
                listener(message);
            } catch (error) {
                // One broken stream must never stop delivery to the others.
                logger.warn({ err: error, channel }, 'Live event listener failed');
            }
        }
    }

    /** Forgets every channel; used when the connection is lost and its subscriptions with it. */
    clear(): void {
        this.entries.clear();
    }

    channelCount(): number {
        return this.entries.size;
    }

    listenerCount(channel: string): number {
        return this.entries.get(channel)?.listeners.size ?? 0;
    }
}

/**
 * Redis Pub/Sub ignores the logical database number, so tests (database 1) and a running dev
 * server (database 0) would otherwise share every channel.
 */
export const channelPrefixFor = (nodeEnv: Env['NODE_ENV']): string => {
    return nodeEnv === 'test' ? 'test:' : '';
};

const CHANNEL_PREFIX = channelPrefixFor(env.NODE_ENV);

export const redisChannel = (channel: string): string => `${CHANNEL_PREFIX}${channel}`;

/**
 * Dedicated connection: in subscriber mode (RESP2) Redis refuses every normal command, so the
 * shared client keeps serving caches, limits and tickets. lazyConnect: server.ts calls connect().
 * No autoResubscribe: after a reconnect every stream is ended and re-opened from a snapshot.
 */
export const subscriber = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    autoResubscribe: false,
    maxRetriesPerRequest: 1,
});

const channels = new ChannelSubscriptions({
    subscribe: (channel) => subscriber.subscribe(channel),
    unsubscribe: (channel) => subscriber.unsubscribe(channel),
});

const lostHandlers = new Set<() => void>();

subscriber.on('message', (channel: string, message: string) => {
    channels.dispatch(channel, message);
});

// Messages published while the connection was down are gone for good; listeners must resync.
subscriber.on('close', () => {
    channels.clear();

    for (const handler of lostHandlers) {
        handler();
    }
});

export const onSubscriberLost = (handler: () => void): void => {
    lostHandlers.add(handler);
};

export const subscribeChannel = async (
    channel: string,
    listener: MessageListener,
): Promise<void> => {
    await channels.add(redisChannel(channel), listener);
};

export const unsubscribeChannel = async (
    channel: string,
    listener: MessageListener,
): Promise<void> => {
    await channels.remove(redisChannel(channel), listener);
};

/**
 * Post-commit and best effort: the change already stands, so a Redis error is logged, never
 * thrown. A client that missed the event catches up from the REST snapshot when it reconnects.
 */
export const publishEvent = async (channel: string, payload: object): Promise<void> => {
    try {
        await redis.publish(redisChannel(channel), JSON.stringify(payload));
    } catch (error) {
        logger.warn({ err: error, channel }, 'Live event not published');
    }
};

// QUIT is allowed in subscriber mode; while reconnecting, disconnect() also stops the retry loop.
export const closeSubscriber = async (): Promise<void> => {
    if (subscriber.status === 'ready') {
        await subscriber.quit();
        return;
    }

    subscriber.disconnect();
};
