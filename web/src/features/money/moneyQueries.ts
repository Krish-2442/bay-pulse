import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { api } from '../../lib/apiClient';
import type { components } from '../../lib/apiSchema';

type Schemas = components['schemas'];

export type Balance = Schemas['Balance'];
export type Payment = Schemas['Payment'];
export type LedgerEntry = Schemas['LedgerEntry'];
export type Checkout = Schemas['Checkout'];
export type PaymentStatus = Payment['status'];

export type ConfirmationState = 'confirming' | 'captured' | 'expired' | 'stalled';

export interface PaymentConfirmation {
    state: ConfirmationState;
    payment: Payment | null;
    checkAgain: () => void;
}

const PAGE_SIZE = 25;
// A payment created seconds ago is the newest one, so a small first page always holds it
const CONFIRM_PAGE_SIZE = 10;
const CONFIRM_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
const CONFIRM_WINDOW_MS = 60_000;

export const moneyKeys = {
    all: ['money'] as const,
    balances: ['money', 'balances'] as const,
    payments: ['money', 'payments'] as const,
    ledger: (carrierOrgId: string) => ['money', 'ledger', carrierOrgId] as const,
};

export function useBalances() {
    return useQuery({
        queryKey: moneyKeys.balances,
        queryFn: () => api.get('/api/v1/balances'),
    });
}

export function usePaymentPages() {
    return useInfiniteQuery({
        queryKey: moneyKeys.payments,
        initialPageParam: null as string | null,
        queryFn: ({ pageParam }) =>
            api.get('/api/v1/payments', {
                query: { limit: PAGE_SIZE, cursor: pageParam ?? undefined },
            }),
        getNextPageParam: (lastPage) => lastPage.nextCursor,
    });
}

// Operators must name the carrier; null keeps the query off until one is picked
export function useLedgerPages(carrierOrgId: string | null) {
    return useInfiniteQuery({
        queryKey: moneyKeys.ledger(carrierOrgId ?? ''),
        enabled: carrierOrgId !== null,
        initialPageParam: null as string | null,
        queryFn: ({ pageParam }) =>
            api.get('/api/v1/ledger', {
                query: {
                    limit: PAGE_SIZE,
                    cursor: pageParam ?? undefined,
                    carrierOrgId: carrierOrgId ?? undefined,
                },
            }),
        getNextPageParam: (lastPage) => lastPage.nextCursor,
    });
}

/** Balances, payment history and ledger lines all change when a capture posts. */
export function refreshMoney(queryClient: QueryClient): void {
    void queryClient.invalidateQueries({ queryKey: moneyKeys.all });
}

async function findPayment(paymentId: string): Promise<Payment | null> {
    const page = await api.get('/api/v1/payments', { query: { limit: CONFIRM_PAGE_SIZE } });
    return page.items.find((payment) => payment.id === paymentId) ?? null;
}

function confirmationStateOf(payment: Payment | null, isStalled: boolean): ConfirmationState {
    if (payment?.status === 'CAPTURED') {
        return 'captured';
    }

    if (payment?.status === 'EXPIRED') {
        return 'expired';
    }

    return isStalled ? 'stalled' : 'confirming';
}

/**
 * Waits for the signed webhook to capture a payment. The browser never decides that money moved:
 * it polls the payment list at 1, 2, 4, then every 8 seconds, and stops after a minute.
 */
export function usePaymentConfirmation(paymentId: string): PaymentConfirmation {
    const queryClient = useQueryClient();
    const [windowStartedAt, setWindowStartedAt] = useState(() => Date.now());
    const [isStalled, setIsStalled] = useState(false);

    const query = useQuery({
        queryKey: ['payment-confirmation', paymentId],
        queryFn: () => findPayment(paymentId),
        staleTime: 0,
        refetchInterval: (current) => {
            const status = current.state.data?.status;

            if (isStalled || status === 'CAPTURED' || status === 'EXPIRED') {
                return false;
            }

            const step = Math.min(current.state.dataUpdateCount, CONFIRM_DELAYS_MS.length) - 1;
            return CONFIRM_DELAYS_MS[Math.max(step, 0)] ?? CONFIRM_WINDOW_MS;
        },
    });

    const payment = query.data ?? null;
    const state = confirmationStateOf(payment, isStalled);
    const isSettled = state === 'captured' || state === 'expired';

    useEffect(() => {
        if (isSettled) {
            return undefined;
        }

        const remainingMs = windowStartedAt + CONFIRM_WINDOW_MS - Date.now();
        const timer = window.setTimeout(() => setIsStalled(true), Math.max(remainingMs, 0));

        return () => window.clearTimeout(timer);
    }, [isSettled, windowStartedAt]);

    useEffect(() => {
        if (isSettled) {
            refreshMoney(queryClient);
        }
    }, [isSettled, queryClient]);

    function checkAgain(): void {
        setIsStalled(false);
        setWindowStartedAt(Date.now());
        void query.refetch();
    }

    return { state, payment, checkAgain };
}
