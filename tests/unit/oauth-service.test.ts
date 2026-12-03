import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OAuthCallbackQuery } from '../../src/modules/identity/identity.validation.js';
import {
    completeOAuth,
    oauthFlowCookieOptions,
    startOAuth,
} from '../../src/modules/identity/oauth.service.js';
import { AppError } from '../../src/shared/app-error.js';

interface Flow {
    state: string;
    codeVerifier: string;
    nonce: string;
}

interface RejectionCase {
    name: string;
    flowCookie: (validCookie: string) => string | undefined;
    query: (flow: Flow) => OAuthCallbackQuery;
    reason: string;
}

const decodeFlow = (flowCookie: string): Flow => {
    return JSON.parse(Buffer.from(flowCookie, 'base64url').toString('utf8'));
};

const challengeOf = (codeVerifier: string): string => {
    return createHash('sha256').update(codeVerifier).digest('base64url');
};

const otherAttemptState = (): string => decodeFlow(startOAuth('google').flowCookie).state;

const failureOf = async (operation: Promise<unknown>): Promise<unknown> => {
    try {
        await operation;
    } catch (error) {
        return error;
    }

    throw new Error('Expected the operation to fail');
};

afterEach(() => {
    vi.restoreAllMocks();
});

describe('startOAuth', () => {
    it('sends Google the S256 challenge of the cookie verifier, plus state and nonce', () => {
        const { authorizationUrl, flowCookie } = startOAuth('google');
        const url = new URL(authorizationUrl);
        const flow = decodeFlow(flowCookie);

        expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            response_type: 'code',
            client_id: process.env.GOOGLE_CLIENT_ID,
            redirect_uri: 'http://localhost:4000/api/v1/auth/oauth/google/callback',
            scope: 'openid email profile',
            state: flow.state,
            nonce: flow.nonce,
            code_challenge: challengeOf(flow.codeVerifier),
            code_challenge_method: 'S256',
            prompt: 'select_account',
        });
        expect(authorizationUrl).not.toContain(flow.codeVerifier);
    });

    it('asks GitHub for the email scope and never reuses a value between attempts', () => {
        const first = startOAuth('github');
        const second = decodeFlow(startOAuth('github').flowCookie);
        const url = new URL(first.authorizationUrl);
        const flow = decodeFlow(first.flowCookie);

        expect(`${url.origin}${url.pathname}`).toBe('https://github.com/login/oauth/authorize');
        expect(url.searchParams.get('scope')).toBe('read:user user:email');
        expect(url.searchParams.get('code_challenge')).toBe(challengeOf(flow.codeVerifier));
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        expect(url.searchParams.has('nonce')).toBe(false);
        expect(second.state).not.toBe(flow.state);
        expect(second.codeVerifier).not.toBe(flow.codeVerifier);
    });

    it('stores the flow in a 10-minute httpOnly SameSite=Lax cookie on one provider path', () => {
        expect(oauthFlowCookieOptions('github')).toEqual({
            httpOnly: true,
            secure: false,
            sameSite: 'lax',
            path: '/api/v1/auth/oauth/github',
            maxAge: 600_000,
        });
    });
});

describe('completeOAuth', () => {
    const rejections: RejectionCase[] = [
        {
            name: 'no flow cookie (expired, or started in another browser)',
            flowCookie: () => undefined,
            query: (flow) => ({ state: flow.state, code: 'provider-code' }),
            reason: 'flow_expired',
        },
        {
            name: 'a tampered flow cookie',
            flowCookie: (validCookie) => `${validCookie.slice(0, -4)}AAAA`,
            query: (flow) => ({ state: flow.state, code: 'provider-code' }),
            reason: 'flow_expired',
        },
        {
            name: 'a state that does not match the cookie (login CSRF)',
            flowCookie: (validCookie) => validCookie,
            query: () => ({ state: otherAttemptState(), code: 'attacker-code' }),
            reason: 'state_mismatch',
        },
        {
            name: 'consent refused at the provider',
            flowCookie: (validCookie) => validCookie,
            query: (flow) => ({ state: flow.state, error: 'access_denied' }),
            reason: 'access_denied',
        },
    ];

    it.each(rejections)('rejects $name with 400 before contacting the provider', async (rule) => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const { flowCookie } = startOAuth('google');
        const flow = decodeFlow(flowCookie);

        const error = await failureOf(
            completeOAuth('google', rule.query(flow), rule.flowCookie(flowCookie)),
        );

        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({ code: 'VALIDATION_FAILED', statusCode: 400 });
        expect(error).toMatchObject({ details: { issues: [{ code: rule.reason }] } });
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
