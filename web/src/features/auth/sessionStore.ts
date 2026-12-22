import { useSyncExternalStore } from 'react';

import {
    api,
    ApiError,
    clearAccessToken,
    isOrgSuspendedError,
    onAuthFailure,
    refreshSession,
    setAccessToken,
} from '../../lib/apiClient';
import type { CurrentUser, Session } from '../../lib/apiClient';
import { queryClient } from '../../lib/queryClient';
import { hasPendingOAuthAttempt, takeOAuthFailureNotice } from './oauthAttempt';

export type SessionStatus = 'loading' | 'anonymous' | 'authenticated' | 'suspended' | 'unavailable';

export interface SessionSnapshot {
    status: SessionStatus;
    user: CurrentUser | null;
    // One-line message for the next screen: why the user was signed out, or why the API is unreachable
    notice: string | null;
}

// Only means "this browser signed in before"; it holds no token
const SESSION_HINT_KEY = 'bp:session-hint';
// Pages that can arrive with a fresh rt cookie or a signed-in user from another tab
const ALWAYS_RESTORE_PATHS = ['/invitations/accept', '/verify-email'];

let snapshot: SessionSnapshot = { status: 'loading', user: null, notice: null };
const listeners = new Set<() => void>();

function hasSessionHint(): boolean {
    try {
        return window.localStorage.getItem(SESSION_HINT_KEY) === '1';
    } catch {
        // Blocked storage: assume a session might exist and pay for one refresh call
        return true;
    }
}

function setSessionHint(isSignedIn: boolean): void {
    try {
        if (isSignedIn) {
            window.localStorage.setItem(SESSION_HINT_KEY, '1');
        } else {
            window.localStorage.removeItem(SESSION_HINT_KEY);
        }
    } catch {
        // Without storage every load just runs the refresh, as before
    }
}

// A first visit skips the refresh call, so /login renders at once even while the API is asleep
function shouldRestoreSession(): boolean {
    if (hasSessionHint() || hasPendingOAuthAttempt()) {
        return true;
    }

    return ALWAYS_RESTORE_PATHS.includes(window.location.pathname);
}

function setSnapshot(next: SessionSnapshot): void {
    snapshot = next;

    for (const listener of listeners) {
        listener();
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);

    return () => {
        listeners.delete(listener);
    };
}

function getSnapshot(): SessionSnapshot {
    return snapshot;
}

export function useSession(): SessionSnapshot {
    return useSyncExternalStore(subscribe, getSnapshot);
}

export function needsOnboarding(user: CurrentUser): boolean {
    return user.organization === null && user.role !== 'PLATFORM_ADMIN';
}

function showSignedOut(notice: string | null): void {
    setSessionHint(false);
    clearAccessToken();
    queryClient.clear();
    setSnapshot({ status: 'anonymous', user: null, notice });
}

function showSuspended(): void {
    clearAccessToken();
    queryClient.clear();
    setSnapshot({ status: 'suspended', user: snapshot.user, notice: null });
}

function showBootstrapError(error: unknown): void {
    if (isOrgSuspendedError(error)) {
        showSuspended();
        return;
    }

    if (error instanceof ApiError && error.status === 403) {
        showSignedOut(error.message);
        return;
    }

    const message = error instanceof ApiError ? error.message : 'Unexpected sign-in error.';
    clearAccessToken();
    setSnapshot({ status: 'unavailable', user: null, notice: message });
}

// Fired by apiClient when a refresh-and-retry fails mid-session (expired family or suspended org)
onAuthFailure((reason) => {
    if (reason === 'ORG_SUSPENDED') {
        showSuspended();
        return;
    }

    showSignedOut('Your session ended. Please sign in again.');
});

/**
 * Runs once on page load: the HttpOnly rt cookie is the only thing that survives a reload,
 * so a silent refresh re-mints the in-memory access token before any guarded route renders.
 */
export async function bootstrapSession(): Promise<void> {
    if (!shouldRestoreSession()) {
        setSnapshot({ status: 'anonymous', user: null, notice: null });
        return;
    }

    setSnapshot({ status: 'loading', user: null, notice: null });

    try {
        const session = await refreshSession();

        if (session === null) {
            setSessionHint(false);
            const notice = takeOAuthFailureNotice(false);
            setSnapshot({ status: 'anonymous', user: null, notice });
            return;
        }

        const user = await api.get('/api/v1/me');
        takeOAuthFailureNotice(true);
        setSessionHint(true);
        setSnapshot({ status: 'authenticated', user, notice: null });
    } catch (error) {
        showBootstrapError(error);
    }
}

// Used by the app shell's focus refetch; a 403 ORG_SUSPENDED here flips the store via onAuthFailure
export async function fetchCurrentUser(): Promise<CurrentUser> {
    const user = await api.get('/api/v1/me');

    if (snapshot.status === 'authenticated') {
        setSnapshot({ ...snapshot, user });
    }

    return user;
}

export function signIn(session: Session): void {
    setSessionHint(true);
    setAccessToken(session.accessToken);
    setSnapshot({ status: 'authenticated', user: session.user, notice: null });
}

// Organization and role changes only reach the JWT on rotation, so onboarding refreshes right after
export async function reloadSession(): Promise<void> {
    const session = await refreshSession();

    if (session === null) {
        showSignedOut('Your session ended. Please sign in again.');
        return;
    }

    signIn(session);
}

export async function signOut(): Promise<void> {
    try {
        await api.post('/api/v1/auth/logout', { anonymous: true });
        showSignedOut('You have been signed out.');
    } catch {
        showSignedOut('Signed out on this device, but the server could not be reached.');
    }
}
