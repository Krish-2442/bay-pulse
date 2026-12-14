import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { statusAppearance } from '../../components/StatusBadge';
import { api } from '../../lib/apiClient';
import { useEventStream } from '../../lib/useEventStream';
import type { LiveEvent, StreamStatus } from '../../lib/useEventStream';
import { applyLiveAppointment } from './boardState';
import type { YardBoard } from './boardState';
import { useFreshIds } from './useFreshIds';

// After this long without a live connection the board is shown as stale (dimmed + Refresh)
const STALE_AFTER_MS = 30_000;

export interface LiveYardBoard {
    boardQuery: UseQueryResult<YardBoard>;
    streamStatus: StreamStatus;
    freshIds: ReadonlySet<string>;
    announcement: string;
    lastUpdatedAt: number | null;
    isStale: boolean;
}

function announcementFor(event: Exclude<LiveEvent, { type: 'availability.changed' }>): string {
    const { appointment } = event;
    const where = `Door ${appointment.doorCode}, ${appointment.carrierName}`;

    if (event.type === 'detention.started') {
        return `${where}: detention started`;
    }

    return `${where}: ${statusAppearance(appointment.status).label}`;
}

/**
 * The board snapshot plus its live stream. The snapshot is the source of truth: it loads first and
 * reloads on every `ready` frame; events only patch the cached copy in between.
 */
export function useLiveYardBoard(
    facilityId: string | null,
    date: string | null,
    nowMs: number,
): LiveYardBoard {
    const queryClient = useQueryClient();
    const { freshIds, markFresh } = useFreshIds();
    const [announcement, setAnnouncement] = useState('');
    const [connectionLostAt, setConnectionLostAt] = useState<number | null>(null);
    const queryKey = ['yard-board', facilityId, date];

    const boardQuery = useQuery({
        queryKey,
        queryFn:
            facilityId !== null && date !== null
                ? () =>
                      api.get('/api/v1/facilities/{fid}/board', {
                          pathParams: { fid: facilityId },
                          query: { date },
                      })
                : skipToken,
    });

    const stream = useEventStream({
        target: facilityId === null ? null : { channel: 'yard', facilityId },
        onEvent: (event) => {
            // Availability events belong to booking screens, not to the yard board
            if (event.type === 'availability.changed') {
                return;
            }

            queryClient.setQueryData<YardBoard>(queryKey, (board) =>
                board === undefined ? board : applyLiveAppointment(board, event.appointment),
            );
            markFresh(event.appointment.id);
            setAnnouncement(announcementFor(event));
        },
        // Events sent while the stream was down are lost, so every (re)connect reloads the snapshot
        onResync: () => {
            void queryClient.invalidateQueries({ queryKey: ['yard-board', facilityId] });
        },
    });

    useEffect(() => {
        if (stream.status === 'live') {
            setConnectionLostAt(null);
            return;
        }

        if (stream.status === 'reconnecting') {
            setConnectionLostAt((current) => current ?? Date.now());
        }
    }, [stream.status]);

    const lostLongEnough = connectionLostAt !== null && nowMs - connectionLostAt >= STALE_AFTER_MS;

    return {
        boardQuery,
        streamStatus: stream.status,
        freshIds,
        announcement,
        // setQueryData also stamps dataUpdatedAt, so this covers snapshots and live events alike
        lastUpdatedAt: boardQuery.dataUpdatedAt === 0 ? null : boardQuery.dataUpdatedAt,
        isStale: stream.status === 'unavailable' || lostLongEnough,
    };
}
