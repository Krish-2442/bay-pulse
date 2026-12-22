export type OAuthProvider = 'google' | 'github';

// The provider callback answers errors as JSON on the API, never back to the app, so the app
// remembers the attempt and explains a failed one when the user returns without a session
const PENDING_KEY = 'baypulse.oauth-pending';

const PROVIDER_LABELS: Record<OAuthProvider, string> = {
    google: 'Google',
    github: 'GitHub',
};

export function oauthStartPath(provider: OAuthProvider): string {
    return `/api/v1/auth/oauth/${provider}/start`;
}

export function rememberOAuthAttempt(provider: OAuthProvider): void {
    try {
        window.sessionStorage.setItem(PENDING_KEY, provider);
    } catch {
        // Without storage the failure banner is skipped; sign-in itself still works
    }
}

// Coming back from Google or GitHub: the rt cookie was just set, but no session hint exists yet
export function hasPendingOAuthAttempt(): boolean {
    try {
        return window.sessionStorage.getItem(PENDING_KEY) !== null;
    } catch {
        return false;
    }
}

export function takeOAuthFailureNotice(signedIn: boolean): string | null {
    let provider: string | null = null;

    try {
        provider = window.sessionStorage.getItem(PENDING_KEY);
        window.sessionStorage.removeItem(PENDING_KEY);
    } catch {
        provider = null;
    }

    if (signedIn) {
        return null;
    }

    if (provider === 'google' || provider === 'github') {
        const label = PROVIDER_LABELS[provider];
        return `Sign-in with ${label} did not complete. Try again, or use email and password.`;
    }

    return null;
}
