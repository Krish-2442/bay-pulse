import { useQueryClient } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';

import type { DoorType } from '../../components/DoorTypeChip';
import { useEventStream } from '../../lib/useEventStream';
import type { StreamStatus } from '../../lib/useEventStream';
import type { Availability } from './bookingRules';
import { carrierKeys, useAvailability } from './carrierQueries';

export interface LiveAvailability {
    availabilityQuery: UseQueryResult<Availability>;
    streamStatus: StreamStatus;
    lastUpdatedAt: number | null;
}

/**
 * One day's slot grid plus the facility's availability stream. Events only invalidate cached grids:
 * the one on screen refetches once, and grids for other days are just marked stale, so a busy
 * facility never triggers a burst of requests against the shared rate limit.
 */
export function useLiveAvailability(
    facilityId: string | null,
    date: string | null,
    doorType: DoorType,
): LiveAvailability {
    const queryClient = useQueryClient();
    const availabilityQuery = useAvailability(facilityId, date, doorType);

    const stream = useEventStream({
        target: facilityId === null ? null : { channel: 'availability', facilityId },
        onEvent: (event) => {
            if (event.type !== 'availability.changed' || facilityId === null) {
                return;
            }

            // A null date or door type means a facility or door edit: any day may have changed
            if (event.date === null || event.doorType === null) {
                void queryClient.invalidateQueries({
                    queryKey: carrierKeys.availability(facilityId),
                });
                return;
            }

            void queryClient.invalidateQueries({
                queryKey: carrierKeys.availabilityDay(facilityId, event.date, event.doorType),
            });
        },
        // Changes published while the stream was down are lost, so every (re)connect reloads
        onResync: () => {
            if (facilityId !== null) {
                void queryClient.invalidateQueries({
                    queryKey: carrierKeys.availability(facilityId),
                });
            }
        },
    });

    return {
        availabilityQuery,
        streamStatus: stream.status,
        lastUpdatedAt:
            availabilityQuery.dataUpdatedAt === 0 ? null : availabilityQuery.dataUpdatedAt,
    };
}
