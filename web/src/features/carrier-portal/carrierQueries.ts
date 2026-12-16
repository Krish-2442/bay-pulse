import { skipToken, useQuery } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';

import type { DoorType } from '../../components/DoorTypeChip';
import { api } from '../../lib/apiClient';
import type { FacilityPolicy } from './bookingRules';

// The lookup is a carrier's only way to read a facility's rules, so they stay cached for the session
// (sign-out clears the whole query cache)
const LOOKUP_STALE_MS = 5 * 60_000;
// Going back to a day seen seconds ago reuses it: every grid request counts against the
// per-operator rate limit this carrier shares across all of its users
const AVAILABILITY_STALE_MS = 15_000;

export const carrierKeys = {
    lookups: ['facility-lookup'] as const,
    lookup: (code: string) => ['facility-lookup', code] as const,
    availability: (facilityId: string) => ['availability', facilityId] as const,
    availabilityDay: (facilityId: string, date: string, doorType: DoorType) =>
        ['availability', facilityId, date, doorType] as const,
};

export function useFacilityLookup(code: string | null) {
    return useQuery({
        queryKey: carrierKeys.lookup(code ?? ''),
        queryFn:
            code === null
                ? skipToken
                : () => api.get('/api/v1/facilities/lookup', { query: { code } }),
        staleTime: LOOKUP_STALE_MS,
        gcTime: Infinity,
    });
}

/** Exactly one facility, one local day and one door type per request: never a multi-day prefetch. */
export function useAvailability(
    facilityId: string | null,
    date: string | null,
    doorType: DoorType,
) {
    return useQuery({
        queryKey: carrierKeys.availabilityDay(facilityId ?? '', date ?? '', doorType),
        queryFn:
            facilityId !== null && date !== null
                ? () =>
                      api.get('/api/v1/facilities/{fid}/availability', {
                          pathParams: { fid: facilityId },
                          query: { date, doorType },
                      })
                : skipToken,
        staleTime: AVAILABILITY_STALE_MS,
    });
}

/**
 * The rules of a facility this session already looked up, or null. Appointments carry no booking
 * code and carriers cannot list facilities, so a booking opened straight from history may have none.
 */
export function findCachedPolicy(
    queryClient: QueryClient,
    facilityId: string,
): FacilityPolicy | null {
    const cached = queryClient.getQueriesData<FacilityPolicy>({ queryKey: carrierKeys.lookups });

    for (const [, policy] of cached) {
        if (policy !== undefined && policy.id === facilityId) {
            return policy;
        }
    }

    return null;
}
