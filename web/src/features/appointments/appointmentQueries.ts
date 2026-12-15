import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';

import { api } from '../../lib/apiClient';
import type { Appointment, AppointmentStatus, Departure, YardAction } from './appointmentRules';

export interface AppointmentFilters {
    facilityId: string | null;
    status: AppointmentStatus | null;
    from: string | null;
    to: string | null;
}

export interface ActionResult {
    appointment: Appointment;
    departure: Departure | null;
}

const PAGE_SIZE = 25;
// One page covers a booking's whole life (about 4-8 events), so the timeline never paginates
const EVENT_PAGE_SIZE = 100;

export const appointmentKeys = {
    all: ['appointments'] as const,
    list: (filters: AppointmentFilters) => ['appointments', 'list', filters] as const,
    detail: (id: string) => ['appointments', 'detail', id] as const,
    events: (id: string) => ['appointments', 'events', id] as const,
};

export function useAppointmentPages(filters: AppointmentFilters, isEnabled: boolean) {
    return useInfiniteQuery({
        queryKey: appointmentKeys.list(filters),
        enabled: isEnabled,
        initialPageParam: null as string | null,
        queryFn: ({ pageParam }) =>
            api.get('/api/v1/appointments', {
                query: {
                    limit: PAGE_SIZE,
                    cursor: pageParam ?? undefined,
                    facilityId: filters.facilityId ?? undefined,
                    status: filters.status ?? undefined,
                    from: filters.from ?? undefined,
                    to: filters.to ?? undefined,
                },
            }),
        // Keyset paging: the cursor is the last id of the previous page, null after the last page
        getNextPageParam: (lastPage) => lastPage.nextCursor,
    });
}

export function useAppointment(id: string) {
    return useQuery({
        queryKey: appointmentKeys.detail(id),
        queryFn: () => api.get('/api/v1/appointments/{id}', { pathParams: { id } }),
    });
}

export function useAppointmentEvents(id: string) {
    return useQuery({
        queryKey: appointmentKeys.events(id),
        queryFn: () =>
            api.get('/api/v1/appointments/{id}/events', {
                pathParams: { id },
                query: { limit: EVENT_PAGE_SIZE },
            }),
    });
}

/** Sends one yard step. Every endpoint returns the updated appointment except complete. */
export async function runYardAction(id: string, action: YardAction): Promise<ActionResult> {
    const pathParams = { id };

    switch (action.kind) {
        case 'check-in': {
            const appointment = await api.post('/api/v1/appointments/{id}/check-in', {
                pathParams,
            });
            return { appointment, departure: null };
        }
        case 'at-door': {
            const appointment = await api.post('/api/v1/appointments/{id}/at-door', {
                pathParams,
            });
            return { appointment, departure: null };
        }
        case 'complete': {
            // Completing posts the lumper and detention journal, so the API answers with a Departure
            const departure = await api.post('/api/v1/appointments/{id}/complete', {
                pathParams,
            });
            return { appointment: departure.appointment, departure };
        }
        case 'move': {
            const appointment = await api.post('/api/v1/appointments/{id}/move', {
                pathParams,
                body: { dockDoorId: action.dockDoorId },
            });
            return { appointment, departure: null };
        }
        case 'pallets': {
            const appointment = await api.patch('/api/v1/appointments/{id}/pallets', {
                pathParams,
                body: { palletCount: action.palletCount },
            });
            return { appointment, departure: null };
        }
        case 'cancel': {
            const body = action.reason === null ? {} : { reason: action.reason };
            const appointment = await api.post('/api/v1/appointments/{id}/cancel', {
                pathParams,
                body,
            });
            return { appointment, departure: null };
        }
        case 'waive-fee': {
            const appointment = await api.post('/api/v1/appointments/{id}/waive-fee', {
                pathParams,
                body: { reason: action.reason },
            });
            return { appointment, departure: null };
        }
    }
}

/** After any write: the list, the drawer, its timeline and the Live Yard Board all show this booking. */
export function refreshAfterChange(queryClient: QueryClient, appointment: Appointment): void {
    queryClient.setQueryData(appointmentKeys.detail(appointment.id), appointment);
    void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
    void queryClient.invalidateQueries({ queryKey: ['yard-board'] });
}
