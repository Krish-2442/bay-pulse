const INVITATION_KEY = 'bp:pending-invitation';

export function readPendingInvitation(): string | null {
    try {
        return window.localStorage.getItem(INVITATION_KEY);
    } catch {
        return null;
    }
}

export function rememberInvitation(token: string): void {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        return;
    }

    try {
        window.localStorage.setItem(INVITATION_KEY, token);
    } catch {
        // The original invitation link still works when browser storage is blocked.
    }
}

export function clearPendingInvitation(token?: string): void {
    // An older invitation may finish in another tab after a new link was opened.
    if (token !== undefined && token !== readPendingInvitation()) {
        return;
    }

    try {
        window.localStorage.removeItem(INVITATION_KEY);
    } catch {
        // Blocked storage must never prevent sign-out.
    }
}
