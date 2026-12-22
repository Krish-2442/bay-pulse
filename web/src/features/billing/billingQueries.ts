import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { api } from '../../lib/apiClient';
import type { components } from '../../lib/apiSchema';

type Schemas = components['schemas'];

export type Subscription = Schemas['Subscription'];
export type WebhookEndpointSecret = Schemas['WebhookEndpointSecret'];

export type PlanConfirmationState = 'confirming' | 'confirmed' | 'stalled';

export interface PlanConfirmation {
    state: PlanConfirmationState;
    subscription: Subscription | null;
    checkAgain: () => void;
}

const CONFIRM_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
const CONFIRM_WINDOW_MS = 60_000;

export const billingKeys = {
    subscription: ['billing', 'subscription'] as const,
};

export function useSubscription() {
    return useQuery({
        queryKey: billingKeys.subscription,
        queryFn: () => api.get('/api/v1/billing/subscription'),
    });
}

/** A plan change moves limits, the booking horizon and which doors carriers can book. */
export function refreshAfterPlanChange(queryClient: QueryClient): void {
    void queryClient.invalidateQueries({ queryKey: ['billing'] });
    void queryClient.invalidateQueries({ queryKey: ['facilities'] });
    void queryClient.invalidateQueries({ queryKey: ['availability'] });
}

// Pro is confirmed once paidThrough is later than it was before this checkout
function hasAdvanced(subscription: Subscription | undefined, previous: string | null): boolean {
    if (subscription === undefined || subscription.paidThrough === null) {
        return false;
    }

    if (previous === null) {
        return true;
    }

    return Date.parse(subscription.paidThrough) > Date.parse(previous);
}

/**
 * Waits for the signed webhook to activate or extend Pro. GET /payments only lists carrier
 * settlements, so this polls the subscription at 1, 2, 4, then every 8 seconds for a minute.
 */
export function usePlanConfirmation(paymentId: string, previous: string | null): PlanConfirmation {
    const queryClient = useQueryClient();
    const [windowStartedAt, setWindowStartedAt] = useState(() => Date.now());
    const [isStalled, setIsStalled] = useState(false);

    const query = useQuery({
        queryKey: ['plan-confirmation', paymentId],
        queryFn: () => api.get('/api/v1/billing/subscription'),
        staleTime: 0,
        refetchInterval: (current) => {
            if (isStalled || hasAdvanced(current.state.data, previous)) {
                return false;
            }

            const step = Math.min(current.state.dataUpdateCount, CONFIRM_DELAYS_MS.length) - 1;
            return CONFIRM_DELAYS_MS[Math.max(step, 0)] ?? CONFIRM_WINDOW_MS;
        },
    });

    const isConfirmed = hasAdvanced(query.data, previous);

    useEffect(() => {
        if (isConfirmed) {
            return undefined;
        }

        const remainingMs = windowStartedAt + CONFIRM_WINDOW_MS - Date.now();
        const timer = window.setTimeout(() => setIsStalled(true), Math.max(remainingMs, 0));

        return () => window.clearTimeout(timer);
    }, [isConfirmed, windowStartedAt]);

    useEffect(() => {
        if (isConfirmed) {
            refreshAfterPlanChange(queryClient);
        }
    }, [isConfirmed, queryClient]);

    function checkAgain(): void {
        setIsStalled(false);
        setWindowStartedAt(Date.now());
        void query.refetch();
    }

    let state: PlanConfirmationState = 'confirming';

    if (isConfirmed) {
        state = 'confirmed';
    } else if (isStalled) {
        state = 'stalled';
    }

    return { state, subscription: query.data ?? null, checkAgain };
}
