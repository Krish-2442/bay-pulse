import { useEffect, useRef, useState } from 'react';

import { api, ApiError } from './apiClient';
import type { components } from './apiSchema';

type Schemas = components['schemas'];

export type StreamTarget = Schemas['StreamTicketRequest'];
export type StreamEvent = Schemas['StreamEvent'];
export type LiveEvent = Exclude<StreamEvent, Schemas['StreamReadyEvent']>;
export type LiveAppointment = Schemas['LiveAppointment'];
export type StreamStatus = 'connecting' | 'live' | 'reconnecting' | 'unavailable';

export interface EventStreamOptions {
    // null keeps the stream closed, e.g. until the facility id is known
    target: StreamTarget | null;
    onEvent: (event: LiveEvent) => void;
    // Runs after every (re)connect once the server is subscribed: reload the REST snapshot here
    onResync: () => void;
}

export interface EventStreamState {
    status: StreamStatus;
    lastEventAt: number | null;
}

const LIVE_EVENT_TYPES = [
    'appointment.created',
    'appointment.status_changed',
    'appointment.rescheduled',
    'appointment.door_changed',
    'appointment.pallets_updated',
    'detention.started',
    'availability.changed',
] as const satisfies readonly LiveEvent['type'][];

const FIRST_RETRY_MS = 3_000;
const MAX_RETRY_MS = 30_000;
const INITIAL_STATE: EventStreamState = { status: 'connecting', lastEventAt: null };

function retryDelay(attempt: number): number {
    const backoff = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt);

    // Jitter spreads reconnects after a deploy, so open boards do not all return in one second
    return backoff + Math.floor(Math.random() * 1_000);
}

function buildTarget(
    channel: StreamTarget['channel'] | null,
    facilityId: string | null,
): StreamTarget | null {
    if (channel === 'org') {
        return { channel };
    }

    if (channel === null || facilityId === null) {
        return null;
    }

    return { channel, facilityId };
}

function streamUrl(target: StreamTarget, ticket: string): string {
    const query = `ticket=${encodeURIComponent(ticket)}`;

    switch (target.channel) {
        case 'yard':
            return `/api/v1/stream/facilities/${encodeURIComponent(target.facilityId)}?${query}`;
        case 'availability':
            return `/api/v1/stream/availability/${encodeURIComponent(target.facilityId)}?${query}`;
        case 'org':
            return `/api/v1/stream/org?${query}`;
    }
}

// 400, 403 and 404 will not change on a retry; 401 already went through the client's refresh
function isPermanentFailure(error: unknown): boolean {
    return error instanceof ApiError && [400, 401, 403, 404].includes(error.status);
}

function parseLiveEvent(data: unknown): LiveEvent | null {
    if (typeof data !== 'string') {
        return null;
    }

    try {
        return JSON.parse(data) as LiveEvent;
    } catch {
        return null;
    }
}

/**
 * Live updates for one channel. Every connection spends a fresh single-use ticket, waits for the
 * server's `ready` frame (sent after it subscribed), then asks the caller to reload its snapshot,
 * so an event missed while disconnected can never leave the screen stale.
 */
export function useEventStream({
    target,
    onEvent,
    onResync,
}: EventStreamOptions): EventStreamState {
    const [state, setState] = useState<EventStreamState>(INITIAL_STATE);
    const onEventRef = useRef(onEvent);
    const onResyncRef = useRef(onResync);

    // Latest callbacks without reconnecting on every render
    useEffect(() => {
        onEventRef.current = onEvent;
        onResyncRef.current = onResync;
    });

    const channel = target?.channel ?? null;
    const facilityId = target !== null && target.channel !== 'org' ? target.facilityId : null;

    useEffect(() => {
        const builtTarget = buildTarget(channel, facilityId);

        if (builtTarget === null) {
            return undefined;
        }

        // Non-null local copy so TypeScript keeps the narrowed type inside the inner handlers below
        const streamTarget: StreamTarget = builtTarget;
        let stopped = false;
        let generation = 0;
        let source: EventSource | null = null;
        let retryTimer: number | undefined;
        let attempt = 0;

        setState(INITIAL_STATE);

        function scheduleReconnect(): void {
            if (stopped) {
                return;
            }

            setState((current) => ({ ...current, status: 'reconnecting' }));
            retryTimer = window.setTimeout(() => void connect(), retryDelay(attempt));
            attempt += 1;
        }

        function listen(next: EventSource): void {
            next.addEventListener('ready', () => {
                if (source !== next) {
                    return;
                }

                attempt = 0;
                setState((current) => ({ ...current, status: 'live' }));
                onResyncRef.current();
            });

            for (const type of LIVE_EVENT_TYPES) {
                next.addEventListener(type, (message: MessageEvent) => {
                    const event = parseLiveEvent(message.data);

                    if (source === next && event !== null) {
                        setState((current) => ({ ...current, lastEventAt: Date.now() }));
                        onEventRef.current(event);
                    }
                });
            }

            // Any drop, including the server's retry-then-close on shutdown. The ticket is spent, so
            // EventSource's own retry would only get 401: close it and re-ticket instead.
            next.onerror = () => {
                if (source !== next) {
                    return;
                }

                next.close();
                source = null;
                scheduleReconnect();
            };
        }

        async function connect(): Promise<void> {
            const started = generation;
            let ticket: string;

            try {
                const issued = await api.post('/api/v1/stream/ticket', { body: streamTarget });
                ticket = issued.ticket;
            } catch (error) {
                if (stopped || started !== generation) {
                    return;
                }

                if (isPermanentFailure(error)) {
                    setState((current) => ({ ...current, status: 'unavailable' }));
                    return;
                }

                scheduleReconnect();
                return;
            }

            if (stopped || started !== generation) {
                return;
            }

            source = new EventSource(streamUrl(streamTarget, ticket));
            listen(source);
        }

        function disconnect(): void {
            stopped = true;
            // A ticket requested before pagehide may resolve after the page has been restored.
            generation += 1;
            window.clearTimeout(retryTimer);
            source?.close();
            source = null;
        }

        function restore(event: PageTransitionEvent): void {
            if (!event.persisted || !stopped) {
                return;
            }

            stopped = false;
            attempt = 0;
            setState(INITIAL_STATE);
            void connect();
        }

        window.addEventListener('pagehide', disconnect);
        window.addEventListener('pageshow', restore);
        void connect();

        return () => {
            window.removeEventListener('pagehide', disconnect);
            window.removeEventListener('pageshow', restore);
            disconnect();
        };
    }, [channel, facilityId]);

    return state;
}
