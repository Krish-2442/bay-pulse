import { describe, expect, it } from 'vitest';

import {
    ChannelSubscriptions,
    channelPrefixFor,
    type SubscriberConnection,
} from '../../src/infra/redis/pubsub.js';

/** Records the commands the registry sends; nextSubscribe lets a test hold or fail one reply. */
class FakeConnection implements SubscriberConnection {
    readonly commands: string[] = [];
    nextSubscribe: Promise<unknown> | null = null;

    subscribe(channel: string): Promise<unknown> {
        this.commands.push(`SUBSCRIBE ${channel}`);
        const reply = this.nextSubscribe ?? Promise.resolve(1);
        this.nextSubscribe = null;
        return reply;
    }

    unsubscribe(channel: string): Promise<unknown> {
        this.commands.push(`UNSUBSCRIBE ${channel}`);
        return Promise.resolve(0);
    }
}

describe('ChannelSubscriptions', () => {
    it('sends one SUBSCRIBE per channel and fans each message out to every listener', async () => {
        const connection = new FakeConnection();
        const channels = new ChannelSubscriptions(connection);
        const received: string[] = [];

        await channels.add('yard:a', (message) => received.push(`first ${message}`));
        await channels.add('yard:a', (message) => received.push(`second ${message}`));
        channels.dispatch('yard:a', 'm1');
        channels.dispatch('yard:b', 'not ours');

        expect(connection.commands).toEqual(['SUBSCRIBE yard:a']);
        expect(received).toEqual(['first m1', 'second m1']);
    });

    it('unsubscribes only when the last listener of a channel leaves', async () => {
        const connection = new FakeConnection();
        const channels = new ChannelSubscriptions(connection);
        const first = (): void => undefined;
        const second = (): void => undefined;

        await channels.add('yard:a', first);
        await channels.add('yard:a', second);
        await channels.remove('yard:a', first);

        expect(connection.commands).toEqual(['SUBSCRIBE yard:a']);
        expect(channels.listenerCount('yard:a')).toBe(1);

        await channels.remove('yard:a', second);

        expect(connection.commands).toEqual(['SUBSCRIBE yard:a', 'UNSUBSCRIBE yard:a']);
        expect(channels.channelCount()).toBe(0);
    });

    it('lets a listener that joins mid-SUBSCRIBE wait for the same reply', async () => {
        const connection = new FakeConnection();
        const channels = new ChannelSubscriptions(connection);
        let confirm = (): void => undefined;
        connection.nextSubscribe = new Promise((resolve) => {
            confirm = () => resolve(1);
        });

        const first = channels.add('yard:a', () => undefined);
        const second = channels.add('yard:a', () => undefined);
        confirm();
        await Promise.all([first, second]);

        expect(connection.commands).toEqual(['SUBSCRIBE yard:a']);
        expect(channels.listenerCount('yard:a')).toBe(2);
    });

    it('drops a channel whose SUBSCRIBE failed, so the next listener retries it', async () => {
        const connection = new FakeConnection();
        const channels = new ChannelSubscriptions(connection);
        connection.nextSubscribe = Promise.reject(new Error('Connection is closed.'));

        await expect(channels.add('yard:a', () => undefined)).rejects.toThrow('closed');
        expect(channels.channelCount()).toBe(0);

        await channels.add('yard:a', () => undefined);
        expect(connection.commands).toEqual(['SUBSCRIBE yard:a', 'SUBSCRIBE yard:a']);
    });

    it('keeps delivering to the other listeners when one of them throws', async () => {
        const channels = new ChannelSubscriptions(new FakeConnection());
        const received: string[] = [];

        await channels.add('yard:a', () => {
            throw new Error('socket gone');
        });
        await channels.add('yard:a', (message) => received.push(message));
        channels.dispatch('yard:a', 'm1');

        expect(received).toEqual(['m1']);
    });
});

describe('channel prefix', () => {
    it('isolates test channels, because Pub/Sub ignores the Redis database number', () => {
        expect(channelPrefixFor('test')).toBe('test:');
        expect(channelPrefixFor('development')).toBe('');
        expect(channelPrefixFor('production')).toBe('');
    });
});
