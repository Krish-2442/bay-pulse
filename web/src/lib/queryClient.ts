import { QueryClient } from '@tanstack/react-query';

import { ApiError } from './apiClient';

const MAX_QUERY_RETRIES = 2;

function shouldRetryQuery(failureCount: number, error: Error): boolean {
    // A 4xx answer is deterministic; retrying it only burns the caller's rate-limit budget
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        return false;
    }

    return failureCount < MAX_QUERY_RETRIES;
}

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            retry: shouldRetryQuery,
            staleTime: 30_000,
            refetchOnWindowFocus: false,
        },
        mutations: {
            retry: false,
        },
    },
});
