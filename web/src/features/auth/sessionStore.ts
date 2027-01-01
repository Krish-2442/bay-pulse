import { useSyncExternalStore } from 'react';

import {
    api,
    ApiError,
    clearAccessToken,
    getSessionVersion,
    isOrgSuspendedError,
    onAuthFailure,
    refreshSession,
    setSessionCredentials,
} from '../../lib/apiClient';
import type { CurrentUser, Session } from '../../lib/apiClient';
import { queryClient } from '../../lib/queryClient';
import { hasPendingOAuthAttempt, takeOAuthFailureNotice } from './oauthAttempt';
import { clearPendingInvitation } from './pendingInvitation';

export type SessionStatus =
    'loading' | 'anonymous' | 'authenticated' | 'suspended' | 'unavailable' | 'rateLimited';

export interface SessionSnapshot {
    status: SessionStatus;
    user: CurrentUser | null;
    // One-line message for the next screen: why the user was signed out, or why the API is unreachable
    notice: string | null;
    retryAt?: number;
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

export function getSessionSnapshot(): SessionSnapshot {
    return snapshot;
}

export function useSession(): SessionSnapshot {
    return useSyncExternalStore(subscribe, getSessionSnapshot);
}

export function needsOnboarding(user: CurrentUser): boolean {
    return user.organization === null && user.role !== 'PLATFORM_ADMIN';
}

function clearTabSession(notice: string | null): void {
    clearAccessToken();
    queryClient.clear();
    setSnapshot({ status: 'anonymous', user: null, notice });
}

function showSignedOut(notice: string): void {
    clearPendingInvitation();
    setSessionHint(false);
    clearTabSession(notice);
}

window.addEventListener('storage', (event) => {
    try {
        if (event.storageArea != null && event.storageArea !== window.localStorage) {
            return;
        }
    } catch {
        // Storage access can be blocked even when the browser delivers a sign-out event.
    }

    if (event.key === null || (event.key === SESSION_HINT_KEY && event.newValue === null)) {
        clearTabSession('You signed out in another tab.');
    }
});

function showRateLimit(retryAfterSeconds = 0): void {
    setSnapshot({
        status: 'rateLimited',
        user: null,
        notice: null,
        retryAt: Date.now() + retryAfterSeconds * 1000,
    });
}

function showSuspended(): void {
    clearAccessToken();
    queryClient.clear();
    setSnapshot({ status: 'suspended', user: snapshot.user, notice: null });
}

function showBootstrapError(error: unknown): void {
    if (error instanceof ApiError && error.status === 429) {
        showRateLimit(error.retryAfterSeconds);
        return;
    }

    if (isOrgSuspendedError(error)) {
        showSuspended();
        return;
    }

    if (error instanceof ApiError && error.status === 403) {
        showSignedOut(error.message);
        return;
    }

    const message = error instanceof ApiError ? error.message : 'Unexpected sign-in error.';
    setSnapshot({ status: 'unavailable', user: null, notice: message });
}

onAuthFailure((reason, retryAfterSeconds) => {
    if (reason === 'ACCOUNT_CHANGED') {
        clearTabSession('Another account signed in. Please sign in again in this tab.');
        return;
    }

    if (reason === 'RATE_LIMITED') {
        showRateLimit(retryAfterSeconds);
        return;
    }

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

    const restoring: SessionSnapshot = { status: 'loading', user: null, notice: null };
    setSnapshot(restoring);

    try {
        const session = await refreshSession();
        if (snapshot !== restoring) {
            return;
        }

        if (session === null) {
            setSessionHint(false);
            const notice = takeOAuthFailureNotice(false);
            clearTabSession(notice);
            return;
        }

        const user = await api.get('/api/v1/me');
        if (snapshot !== restoring) {
            return;
        }

        takeOAuthFailureNotice(true);
        setSessionHint(true);
        setSnapshot({ status: 'authenticated', user, notice: null });
    } catch (error) {
        if (snapshot === restoring) {
            showBootstrapError(error);
        }
    }
}

// Used by the app shell's focus refetch; a 403 ORG_SUSPENDED here flips the store via onAuthFailure
export async function fetchCurrentUser(): Promise<CurrentUser> {
    const user = await api.get('/api/v1/me');

    if (snapshot.status === 'authenticated' && snapshot.user?.id === user.id) {
        setSnapshot({ ...snapshot, user });
    }

    return user;
}

export function signIn(session: Session, version: number): void {
    if (version !== getSessionVersion()) {
        return;
    }

    setSessionHint(true);
    setSessionCredentials(session);
    setSnapshot({ status: 'authenticated', user: session.user, notice: null });
}

// Organization and role changes only reach the JWT on rotation, so onboarding refreshes right after
export async function reloadSession(options: { afterInvitation?: boolean } = {}): Promise<void> {
    const version = getSessionVersion();
    const userId = snapshot.user?.id;
    const session = await refreshSession({ handleRateLimitLocally: options.afterInvitation });

    if (
        version !== getSessionVersion() ||
        snapshot.status !== 'authenticated' ||
        snapshot.user?.id !== userId
    ) {
        return;
    }

    if (session === null) {
        showSignedOut('Your session ended. Please sign in again.');
        return;
    }

    // Refresh already rotated this user's credentials. Only a new login starts a session.
    setSessionHint(true);
    setSnapshot({ status: 'authenticated', user: session.user, notice: null });
}

export async function signOut(): Promise<void> {
    try {
        await api.post('/api/v1/auth/logout', { anonymous: true });
        showSignedOut('You have been signed out.');
    } catch {
        showSignedOut('Signed out on this device, but the server could not be reached.');
    }
}
