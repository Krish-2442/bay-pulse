import { skipToken, useQuery } from '@tanstack/react-query';

import { api } from '../../lib/apiClient';
import type { components } from '../../lib/apiSchema';

export type Facility = components['schemas']['Facility'];
export type Door = components['schemas']['Door'];

export const facilityKeys = {
    all: ['facilities'] as const,
    doors: (facilityId: string | null) => ['facilities', facilityId, 'doors'] as const,
};

// Same key as the Live Yard Board, so every screen shares one cached facility list
export function useFacilities() {
    return useQuery({
        queryKey: facilityKeys.all,
        queryFn: () => api.get('/api/v1/facilities'),
    });
}

export function useDoors(facilityId: string | null) {
    return useQuery({
        queryKey: facilityKeys.doors(facilityId),
        queryFn:
            facilityId === null
                ? skipToken
                : () =>
                      api.get('/api/v1/facilities/{fid}/doors', {
                          pathParams: { fid: facilityId },
                      }),
    });
}
