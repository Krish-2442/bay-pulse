import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
    CurrentUser,
    LoginBody,
    Session,
} from '../../src/modules/identity/identity.validation.js';

interface Snapshot {
    status: string;
    user: CurrentUser | null;
    retryAt?: number;
}

interface AcceptedInvitation {
    token: string;
    member: CurrentUser;
}

const values = new Map<string, string>();
const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
};
const browser = Object.assign(new EventTarget(), {
    localStorage,
    sessionStorage: {},
    location: { pathname: '/login' },
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
});
const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
vi.stubGlobal('window', browser);
vi.stubGlobal('navigator', {});
vi.stubGlobal('fetch', send);

// Load the browser modules after installing the storage listener's window in Node.
const auth = '../../web/src/features/auth';
const lib = '../../web/src/lib';
const { api, getSessionVersion, isServerWaking } = (await import(`${lib}/apiClient.ts`)) as {
    api: {
        get(path: string): Promise<unknown>;
        post(path: string, options: { body: object; idempotencyKey: string }): Promise<unknown>;
        delete(path: string): Promise<void>;
    };
    getSessionVersion(): number;
    isServerWaking(): boolean;
};
const { queryClient } = (await import(`${lib}/queryClient.ts`)) as {
    queryClient: {
        setQueryData(key: string[], value: string): void;
        getQueryData(key: string[]): unknown;
        clear(): void;
    };
};
const { signIn, bootstrapSession, reloadSession, getSessionSnapshot } = (await import(
    `${auth}/sessionStore.ts`
)) as {
    signIn(session: Session, version: number): void;
    bootstrapSession(): Promise<void>;
    reloadSession(): Promise<void>;
    getSessionSnapshot(): Snapshot;
};
const { loginWithPassword } = (await import(`${auth}/LoginPage.tsx`)) as {
    loginWithPassword(form: LoginBody): Promise<void>;
};
const { finishInvitation, invitationDestination } = (await import(
    `${auth}/AcceptInvitationPage.tsx`
)) as {
    finishInvitation(
        token: string,
        accepted: AcceptedInvitation | null,
        markAccepted: (invitation: AcceptedInvitation) => void,
    ): Promise<void>;
    invitationDestination(session: Snapshot, member: CurrentUser): string | null;
};

const hint = 'bp:session-hint';
const pending = 'bp:pending-invitation';
const token = 'a'.repeat(43);
const refresh = '/api/v1/auth/refresh';
const accept = '/api/v1/invitations/accept';
const user: CurrentUser = {
    id: 'user-a',
    email: 'member@example.test',
    displayName: 'Ananya',
    emailVerified: true,
    organization: null,
    role: null,
};
const member: CurrentUser = {
    ...user,
    organization: { id: 'org-a', name: 'Depot', type: 'OPERATOR', status: 'ACTIVE' },
    role: 'GATE_CLERK',
};
const session: Session = { user, accessToken: 'first', expiresIn: 900, tokenType: 'Bearer' };
const rotated = { ...session, accessToken: 'rotated' };

function success(data: unknown): Response {
    return Response.json({ success: true, data });
}

function storageEvent(key: string | null, storageArea: object = localStorage): void {
    const event = Object.assign(new Event('storage'), { storageArea, key, newValue: null });
    browser.dispatchEvent(event);
}

beforeEach(() => {
    values.clear();
    send.mockReset();
    signIn(session, getSessionVersion());
});

afterEach(() => {
    queryClient.clear();
    vi.useRealTimers();
});

afterAll(() => vi.unstubAllGlobals());

describe('cross-tab sign-out', () => {
    it('ignores session storage, then clears the tab and cache without deleting a newer invite', () => {
        queryClient.setQueryData(['team'], 'private data');
        const version = getSessionVersion();
        storageEvent(null, browser.sessionStorage);
        expect(getSessionVersion()).toBe(version);
        expect(getSessionSnapshot().status).toBe('authenticated');

        values.clear();
        values.set(pending, token);
        storageEvent(null);
        expect(getSessionVersion()).toBe(version + 1);
        expect(getSessionSnapshot()).toMatchObject({ status: 'anonymous', user: null });
        expect(queryClient.getQueryData(['team'])).toBeUndefined();
        expect(values.get(pending)).toBe(token);
    });

    it('cannot restore credentials or the session hint from a refresh started before clear', async () => {
        const reply = Promise.withResolvers<Response>();
        send.mockReturnValueOnce(reply.promise);
        const boot = bootstrapSession();
        expect(send).toHaveBeenCalledOnce();

        values.clear();
        storageEvent(null);
        reply.resolve(success(rotated));
        await boot;

        expect(send).toHaveBeenCalledOnce();
        expect(getSessionSnapshot().status).toBe('anonymous');
        expect(values.has(hint)).toBe(false);
        send.mockResolvedValueOnce(new Response(null, { status: 401 }));
        await expect(api.get('/api/v1/me')).rejects.toMatchObject({ status: 401 });
        expect(new Headers(send.mock.calls[1]?.[1].headers).has('Authorization')).toBe(false);
    });
});

describe('session boundaries', () => {
    it('stops a delayed 502 retry before a second fetch after sign-out', async () => {
        vi.useFakeTimers();
        send.mockResolvedValueOnce(new Response(null, { status: 502 }));
        const request = api.get('/api/v1/me');
        await vi.advanceTimersByTimeAsync(0);
        expect(isServerWaking()).toBe(true);

        values.delete(hint);
        values.set(pending, token);
        storageEvent(hint);
        const rejected = expect(request).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
        await vi.advanceTimersByTimeAsync(2000);
        await rejected;
        expect(send).toHaveBeenCalledOnce();
        expect(isServerWaking()).toBe(false);
        expect(values.get(pending)).toBe(token);
    });

    it('uses the rotated bearer and original checkout key after a same-user refresh', async () => {
        vi.useFakeTimers();
        send.mockResolvedValueOnce(new Response(null, { status: 502 }))
            .mockResolvedValueOnce(success(rotated))
            .mockResolvedValueOnce(success({ paymentId: 'paid' }));
        const version = getSessionVersion();
        const idempotencyKey = 'same-checkout-key';
        const request = api.post('/api/v1/payments/checkout', {
            body: { operatorOrgId: 'org-a' },
            idempotencyKey,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(isServerWaking()).toBe(true);
        await reloadSession();
        expect(getSessionVersion()).toBe(version);
        await vi.advanceTimersByTimeAsync(2000);
        await expect(request).resolves.toEqual({ paymentId: 'paid' });

        const headers = send.mock.calls.map(([, init]) => new Headers(init.headers));
        expect(headers.map((h) => h.get('Authorization'))).toEqual([
            'Bearer first',
            null,
            'Bearer rotated',
        ]);
        expect(headers.map((h) => h.get('Idempotency-Key'))).toEqual([
            idempotencyKey,
            null,
            idempotencyKey,
        ]);
    });

    it('rejects an authenticated 204 that completed after a new login', async () => {
        const reply = Promise.withResolvers<Response>();
        send.mockReturnValueOnce(reply.promise);
        const request = api.delete('/api/v1/webhook-endpoint');
        signIn({ ...session, user: { ...user, id: 'user-b' } }, getSessionVersion());
        reply.resolve(new Response(null, { status: 204 }));
        await expect(request).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
        expect(getSessionSnapshot().user?.id).toBe('user-b');
    });

    it('ends the session when the shared cookie refreshes as a different user', async () => {
        const version = getSessionVersion();
        send.mockResolvedValueOnce(success({ ...rotated, user: { ...user, id: 'user-b' } }));
        await expect(reloadSession()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
        expect(getSessionVersion()).toBe(version + 1);
        expect(getSessionSnapshot().status).toBe('anonymous');
    });

    it('settles a stale login without signing in and permits a fresh login after sign-out', async () => {
        const form = { email: user.email, password: 'test passphrase' };
        const reply = Promise.withResolvers<Response>();
        send.mockReturnValueOnce(reply.promise).mockResolvedValueOnce(success(session));
        const attempt = loginWithPassword(form);
        values.delete(hint);
        storageEvent(hint);
        const version = getSessionVersion();
        reply.resolve(success(session));
        await expect(attempt).resolves.toBeUndefined();
        expect(getSessionSnapshot().status).toBe('anonymous');
        expect(values.has(hint)).toBe(false);
        expect(getSessionVersion()).toBe(version);

        await loginWithPassword(form);
        expect(getSessionVersion()).toBe(version + 1);
        expect(getSessionSnapshot()).toMatchObject({ status: 'authenticated', user });
        expect(values.get(hint)).toBe('1');
    });
});

describe('invitation recovery', () => {
    let accepted: AcceptedInvitation | null;
    function markAccepted(invitation: AcceptedInvitation): void {
        accepted = invitation;
    }

    beforeEach(() => {
        accepted = null;
        values.set(pending, token);
    });

    it.each([503, 429, 0])(
        'retries only refresh after a transient failure (status %i)',
        async (status) => {
            send.mockResolvedValueOnce(success(member));
            if (status === 0) {
                send.mockRejectedValueOnce(new TypeError('offline'));
            } else {
                const error = { code: 'DEPENDENCY_UNAVAILABLE', message: 'Try again' };
                send.mockResolvedValueOnce(
                    Response.json(
                        { error },
                        {
                            status,
                            headers: { 'Retry-After': '60' },
                        },
                    ),
                );
            }
            send.mockResolvedValueOnce(success({ ...rotated, user: member }));

            const first = finishInvitation(token, accepted, markAccepted);
            if (status === 429) {
                await expect(first).rejects.toMatchObject({ status, retryAfterSeconds: 60 });
            } else {
                await expect(first).rejects.toMatchObject({ status });
            }
            expect(values.has(pending)).toBe(false);
            expect(accepted).toEqual({ token, member });
            expect(getSessionSnapshot().status).toBe('authenticated');
            expect(invitationDestination(getSessionSnapshot(), member)).toBeNull();

            await finishInvitation(token, accepted, markAccepted);
            expect(send.mock.calls.map(([url]) => url)).toEqual([accept, refresh, refresh]);
            expect(invitationDestination(getSessionSnapshot(), member)).toBe('/');
        },
    );

    it('sends a signed-out member to login without restoring the consumed invitation', async () => {
        send.mockResolvedValueOnce(success(member)).mockResolvedValueOnce(
            new Response(null, { status: 401 }),
        );
        await finishInvitation(token, accepted, markAccepted);
        expect(getSessionSnapshot().status).toBe('anonymous');
        expect(invitationDestination(getSessionSnapshot(), member)).toBe('/login');
        expect(values.has(pending)).toBe(false);
    });

    it('waits for the accepted organization and role even when refresh succeeds', async () => {
        send.mockResolvedValueOnce(success(member))
            .mockResolvedValueOnce(success(rotated))
            .mockResolvedValueOnce(success({ ...rotated, user: { ...member, role: null } }))
            .mockResolvedValueOnce(success({ ...rotated, user: member }));

        await finishInvitation(token, accepted, markAccepted);
        expect(invitationDestination(getSessionSnapshot(), member)).toBeNull();
        await finishInvitation(token, accepted, markAccepted);
        expect(invitationDestination(getSessionSnapshot(), member)).toBeNull();
        await finishInvitation(token, accepted, markAccepted);
        expect(invitationDestination(getSessionSnapshot(), member)).toBe('/');
        expect(send.mock.calls.map(([url]) => url)).toEqual([accept, refresh, refresh, refresh]);
    });

    it('accepts again only for a different URL token', async () => {
        const nextToken = 'b'.repeat(43);
        send.mockResolvedValueOnce(success(member))
            .mockResolvedValueOnce(success(rotated))
            .mockResolvedValueOnce(success(member))
            .mockResolvedValueOnce(success({ ...rotated, user: member }));
        await finishInvitation(token, accepted, markAccepted);
        await finishInvitation(nextToken, accepted, markAccepted);
        expect(accepted).toEqual({ token: nextToken, member });
        expect(send.mock.calls.map(([url]) => url)).toEqual([accept, refresh, accept, refresh]);
        expect(send.mock.calls[2]?.[1].body).toBe(JSON.stringify({ token: nextToken }));
    });

    it('still shows the global rate limit for an ordinary reload', async () => {
        vi.useFakeTimers();
        send.mockResolvedValueOnce(
            new Response(null, { status: 429, headers: { 'Retry-After': '60' } }),
        );
        await expect(reloadSession()).rejects.toMatchObject({ status: 429 });
        expect(getSessionSnapshot()).toMatchObject({
            status: 'rateLimited',
            retryAt: Date.now() + 60_000,
        });
    });
});

describe('Retry-After', () => {
    it('accepts trimmed positive seconds and rounds a future HTTP date up', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-31T12:00:00.500Z'));
        for (const value of ['60', ' 60 ', 'Thu, 31 Dec 2026 12:01:00 GMT']) {
            send.mockResolvedValueOnce(
                new Response(null, { status: 429, headers: { 'Retry-After': value } }),
            );
            await expect(api.get('/api/v1/me')).rejects.toMatchObject({ retryAfterSeconds: 60 });
        }
    });

    it('allows immediate manual retry for missing, invalid or past values', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-31T12:00:00Z'));
        for (const value of [
            null,
            '',
            '0',
            '-5',
            '12abc',
            '1.5',
            '1e2',
            'invalid',
            'Thu, 31 Dec 2026 11:59:59 GMT',
        ]) {
            const headers = new Headers();
            if (value !== null) {
                headers.set('Retry-After', value);
            }
            send.mockResolvedValueOnce(new Response(null, { status: 429, headers }));
            await expect(api.get('/api/v1/me')).rejects.toMatchObject({
                status: 429,
                retryAfterSeconds: undefined,
            });
        }
    });
});
