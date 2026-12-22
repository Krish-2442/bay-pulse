import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { api } from '../../lib/apiClient';
import type { components } from '../../lib/apiSchema';

type Schemas = components['schemas'];

export type TeamMember = Schemas['TeamMember'];
export type Invitation = Schemas['Invitation'];
export type InvitableRole = Schemas['CreateInvitationRequest']['role'];
export type AdminOrganization = Schemas['AdminOrganization'];
export type OrganizationType = AdminOrganization['type'];
export type OrganizationStatus = AdminOrganization['status'];

export interface OrganizationFilters {
    type: OrganizationType | null;
    status: OrganizationStatus | null;
    // Name contains; empty means no filter
    q: string;
}

const PAGE_SIZE = 25;

export const adminKeys = {
    team: ['team'] as const,
    organizations: ['admin', 'organizations'] as const,
    organizationList: (filters: OrganizationFilters) =>
        ['admin', 'organizations', filters.type, filters.status, filters.q] as const,
};

export function useTeam() {
    return useQuery({
        queryKey: adminKeys.team,
        queryFn: () => api.get('/api/v1/team'),
    });
}

export function useOrganizationPages(filters: OrganizationFilters) {
    return useInfiniteQuery({
        queryKey: adminKeys.organizationList(filters),
        initialPageParam: null as string | null,
        queryFn: ({ pageParam }) =>
            api.get('/api/v1/admin/organizations', {
                query: {
                    limit: PAGE_SIZE,
                    cursor: pageParam ?? undefined,
                    type: filters.type ?? undefined,
                    status: filters.status ?? undefined,
                    q: filters.q === '' ? undefined : filters.q,
                },
            }),
        getNextPageParam: (lastPage) => lastPage.nextCursor,
    });
}
