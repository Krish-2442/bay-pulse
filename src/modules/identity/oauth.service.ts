import { createHash, timingSafeEqual } from 'node:crypto';

import type { CookieOptions } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { OAuthProvider, OrgStatus } from '../../generated/prisma/enums.js';
import type { ValidationIssue } from '../../http/validate.js';
import { withTx, type Tx } from '../../infra/db/tx.js';
import { AppError } from '../../shared/app-error.js';
import { newId } from '../../shared/ids.js';
import { createLogger } from '../../shared/logger.js';
import { getCurrentUser } from './auth.service.js';
import type { OAuthCallbackQuery, OAuthProviderParams } from './identity.validation.js';
import { issueRefreshToken, newOpaqueToken } from './token.service.js';

export type ProviderName = OAuthProviderParams['provider'];

export interface OAuthStart {
    authorizationUrl: string;
    flowCookie: string;
}

/** Secrets of one login attempt; between start and callback they live only in the flow cookie. */
interface OAuthFlow {
    state: string;
    codeVerifier: string;
    nonce: string;
}

/** The identity both providers are normalized into. */
interface ProviderProfile {
    provider: OAuthProvider;
    providerUserId: string;
    email: string;
    emailVerified: boolean;
    displayName: string;
}

interface LockedUser {
    id: string;
    verified: boolean;
}

export const OAUTH_FLOW_COOKIE = 'oauth_flow';

const FLOW_TTL_MS = 10 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 5_000;
const DISPLAY_NAME_MAX_LENGTH = 80;

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Google issues ID tokens under both spellings of its issuer.
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_API_URL = 'https://api.github.com';

// jose caches Google's public keys and downloads them again only when an unknown kid appears.
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

const logger = createLogger('oauth');

const opaqueValueSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const flowSchema = z.object({
    state: opaqueValueSchema,
    codeVerifier: opaqueValueSchema,
    nonce: opaqueValueSchema,
});

const providerErrorSchema = z.object({ error: z.string() });

const googleTokenSchema = z.object({ id_token: z.string().min(1) });

const googleClaimsSchema = z.object({
    sub: z.string().min(1).max(64),
    email: z.string().min(3).max(254),
    email_verified: z.boolean(),
    nonce: z.string(),
    name: z.string().optional(),
});

const githubTokenSchema = z.object({ access_token: z.string().min(1) });

const githubUserSchema = z.object({
    id: z.number().int().positive(),
    login: z.string().min(1),
    name: z.string().nullable(),
});

const githubEmailsSchema = z.array(
    z.object({
        email: z.string().min(3).max(254),
        primary: z.boolean(),
        verified: z.boolean(),
    }),
);

type GoogleClaims = z.infer<typeof googleClaimsSchema>;

const callbackRejected = (path: string, code: string, message: string): AppError => {
    const issue: ValidationIssue = { location: 'query', path, code, message };
    return new AppError('VALIDATION_FAILED', message, 400, { issues: [issue] });
};

const signInFailed = (): AppError => {
    return new AppError('UNAUTHENTICATED', 'Sign-in could not be completed; start again', 401);
};

const emailNotVerified = (): AppError => {
    return new AppError('FORBIDDEN', 'The provider has not verified this email address', 403, {
        reason: 'EMAIL_NOT_VERIFIED',
    });
};

// Constant-time comparison, so response timing never reveals how much of a guess was right.
const safeEqual = (left: string, right: string): boolean => {
    const leftBytes = Buffer.from(left);
    const rightBytes = Buffer.from(right);

    return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
};

const codeChallengeOf = (codeVerifier: string): string => {
    return createHash('sha256').update(codeVerifier).digest('base64url');
};

const displayNameOf = (name: string | null | undefined, email: string): string => {
    const trimmed = name?.trim() ?? '';
    const localPart = email.split('@')[0] ?? email;
    const chosen = trimmed.length > 0 ? trimmed : localPart;

    return chosen.slice(0, DISPLAY_NAME_MAX_LENGTH);
};

export const oauthCallbackUrl = (provider: ProviderName): string => {
    // Built from configuration, never from the Host header, which any client can set.
    return new URL(`/api/v1/auth/oauth/${provider}/callback`, env.API_ORIGIN).toString();
};

export const oauthFlowCookieOptions = (provider: ProviderName): CookieOptions => {
    return {
        httpOnly: true,
        secure: env.NODE_ENV === 'production',
        // Lax, not Strict: the provider's redirect back is a cross-site navigation, and browsers
        // withhold Strict cookies on those, which would fail every state check.
        sameSite: 'lax',
        // One cookie per provider path, so Google and GitHub attempts never overwrite each other.
        path: `/api/v1/auth/oauth/${provider}`,
        maxAge: FLOW_TTL_MS,
    };
};

const authorizationUrl = (provider: ProviderName, flow: OAuthFlow): string => {
    const codeChallenge = codeChallengeOf(flow.codeVerifier);

    if (provider === 'google') {
        const url = new URL(GOOGLE_AUTHORIZE_URL);
        url.search = new URLSearchParams({
            response_type: 'code',
            client_id: env.GOOGLE_CLIENT_ID,
            redirect_uri: oauthCallbackUrl(provider),
            scope: 'openid email profile',
            state: flow.state,
            nonce: flow.nonce,
            code_challenge: codeChallenge,
            code_challenge_method: 'S256',
            prompt: 'select_account',
        }).toString();
        return url.toString();
    }

    const url = new URL(GITHUB_AUTHORIZE_URL);
    url.search = new URLSearchParams({
        client_id: env.GITHUB_CLIENT_ID,
        redirect_uri: oauthCallbackUrl(provider),
        scope: 'read:user user:email',
        state: flow.state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
    }).toString();
    return url.toString();
};

/**
 * Begins a login. The state, PKCE verifier and nonce go into the flow cookie; the provider only
 * ever sees the state, the nonce and the SHA-256 challenge of the verifier.
 */
export const startOAuth = (provider: ProviderName): OAuthStart => {
    const flow: OAuthFlow = {
        state: newOpaqueToken(),
        codeVerifier: newOpaqueToken(),
        // Only Google echoes it back (inside the ID token); GitHub has no ID token and ignores it.
        nonce: newOpaqueToken(),
    };
    const flowCookie = Buffer.from(JSON.stringify(flow)).toString('base64url');

    return { authorizationUrl: authorizationUrl(provider, flow), flowCookie };
};

const decodeFlowCookie = (flowCookie: string): unknown => {
    try {
        return JSON.parse(Buffer.from(flowCookie, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
};

const readFlow = (flowCookie: string | undefined): OAuthFlow => {
    const decoded = flowCookie === undefined ? null : decodeFlowCookie(flowCookie);
    const parsed = flowSchema.safeParse(decoded);

    if (!parsed.success) {
        const message = 'Sign-in attempt expired or began in another browser; start again';
        throw callbackRejected('state', 'flow_expired', message);
    }

    return parsed.data;
};

const callProvider = async (url: string, init: RequestInit): Promise<Response> => {
    try {
        return await fetch(url, { ...init, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
    } catch (error) {
        logger.warn({ err: error, url }, 'OAuth provider unreachable');
        throw new AppError('DEPENDENCY_UNAVAILABLE', 'Sign-in provider unreachable; retry', 503);
    }
};

const readProviderJson = async <T>(
    response: Response,
    schema: z.ZodType<T>,
    step: string,
): Promise<T> => {
    const body: unknown = await response.json().catch(() => null);
    const parsed = schema.safeParse(body);

    if (response.ok && parsed.success) {
        return parsed.data;
    }

    // Only the provider's error code is logged, never the code, a token or the response body.
    const providerError = providerErrorSchema.safeParse(body);
    const errorCode = providerError.success ? providerError.data.error : undefined;
    logger.warn({ step, status: response.status, errorCode }, 'OAuth provider rejected request');

    throw signInFailed();
};

const verifyGoogleIdToken = async (idToken: string, nonce: string): Promise<GoogleClaims> => {
    let payload: JWTPayload;

    try {
        // The RS256 allow-list rejects alg=none and HMAC-signed-with-the-public-key confusion.
        const verified = await jwtVerify(idToken, googleKeys, {
            algorithms: ['RS256'],
            issuer: GOOGLE_ISSUERS,
            audience: env.GOOGLE_CLIENT_ID,
            clockTolerance: 5,
        });
        payload = verified.payload;
    } catch (error) {
        logger.warn({ err: error }, 'Google ID token failed verification');
        throw signInFailed();
    }

    const claims = googleClaimsSchema.safeParse(payload);

    // The nonce binds the ID token to this browser's attempt, so a captured one cannot be replayed.
    if (!claims.success || !safeEqual(claims.data.nonce, nonce)) {
        throw signInFailed();
    }

    return claims.data;
};

const fetchGoogleProfile = async (code: string, flow: OAuthFlow): Promise<ProviderProfile> => {
    const response = await callProvider(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: oauthCallbackUrl('google'),
            client_id: env.GOOGLE_CLIENT_ID,
            client_secret: env.GOOGLE_CLIENT_SECRET,
            // PKCE: Google hashes the verifier and compares it with the challenge sent at start.
            code_verifier: flow.codeVerifier,
        }),
    });
    const tokens = await readProviderJson(response, googleTokenSchema, 'google token exchange');
    const claims = await verifyGoogleIdToken(tokens.id_token, flow.nonce);

    return {
        provider: OAuthProvider.GOOGLE,
        providerUserId: claims.sub,
        email: claims.email.toLowerCase(),
        emailVerified: claims.email_verified,
        displayName: displayNameOf(claims.name, claims.email),
    };
};

const getGitHubResource = async <T>(
    path: string,
    accessToken: string,
    schema: z.ZodType<T>,
): Promise<T> => {
    const response = await callProvider(`${GITHUB_API_URL}${path}`, {
        headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${accessToken}`,
            'User-Agent': 'BayPulse',
            'X-GitHub-Api-Version': '2022-11-28',
        },
    });

    return readProviderJson(response, schema, `github ${path}`);
};

const fetchGitHubProfile = async (code: string, flow: OAuthFlow): Promise<ProviderProfile> => {
    const response = await callProvider(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({
            client_id: env.GITHUB_CLIENT_ID,
            client_secret: env.GITHUB_CLIENT_SECRET,
            code,
            redirect_uri: oauthCallbackUrl('github'),
            code_verifier: flow.codeVerifier,
        }),
    });
    // GitHub answers a rejected code with HTTP 200 and an error body, so the schema decides.
    const token = await readProviderJson(response, githubTokenSchema, 'github token exchange');
    const user = await getGitHubResource('/user', token.access_token, githubUserSchema);
    const emails = await getGitHubResource('/user/emails', token.access_token, githubEmailsSchema);

    // Only the primary address counts: the one the user chose, and only once GitHub verified it.
    const primary = emails.find((entry) => entry.primary);

    if (primary === undefined) {
        throw emailNotVerified();
    }

    return {
        provider: OAuthProvider.GITHUB,
        providerUserId: String(user.id),
        email: primary.email.toLowerCase(),
        emailVerified: primary.verified,
        displayName: displayNameOf(user.name ?? user.login, primary.email),
    };
};

const fetchProfile = async (
    provider: ProviderName,
    code: string,
    flow: OAuthFlow,
): Promise<ProviderProfile> => {
    if (provider === 'google') {
        return fetchGoogleProfile(code, flow);
    }

    return fetchGitHubProfile(code, flow);
};

const lockUserByEmail = async (tx: Tx, profile: ProviderProfile): Promise<LockedUser> => {
    // A first sign-in creates a verified, password-less account. DO NOTHING lets a concurrent
    // callback for the same email reuse that row instead of failing on the unique email.
    await tx.$executeRaw`
        INSERT INTO users (id, email, display_name, email_verified_at)
        VALUES (${newId()}::uuid, ${profile.email}, ${profile.displayName}, now())
        ON CONFLICT (email) DO NOTHING
    `;

    const rows = await tx.$queryRaw<LockedUser[]>`
        SELECT id, email_verified_at IS NOT NULL AS verified
        FROM users
        WHERE email = ${profile.email}
        FOR UPDATE
    `;
    const user = rows[0];

    if (user === undefined) {
        throw new Error('User row missing right after its upsert');
    }

    return user;
};

const linkProvider = async (tx: Tx, userId: string, profile: ProviderProfile): Promise<void> => {
    const existing = await tx.oAuthAccount.findUnique({
        where: { userId_provider: { userId, provider: profile.provider } },
        select: { providerUserId: true },
    });

    if (existing === null) {
        await tx.oAuthAccount.create({
            data: { userId, provider: profile.provider, providerUserId: profile.providerUserId },
        });
        return;
    }

    // A second identity from the same provider never silently replaces the first link.
    if (existing.providerUserId !== profile.providerUserId) {
        const message = 'A different account from this provider is already linked';
        throw new AppError('INVALID_STATE', message, 409);
    }
};

/**
 * The user for a provider identity: an existing link first, else the account holding the same
 * provider-verified email (which gets linked), else a new account. withTx may run this again
 * after a deadlock, so it makes no network calls.
 */
const findOrLinkUser = async (profile: ProviderProfile): Promise<string> => {
    return withTx(async (tx) => {
        const linked = await tx.oAuthAccount.findUnique({
            where: {
                provider_providerUserId: {
                    provider: profile.provider,
                    providerUserId: profile.providerUserId,
                },
            },
            select: { userId: true },
        });

        if (linked !== null) {
            return linked.userId;
        }

        const user = await lockUserByEmail(tx, profile);

        // Pre-account-takeover guard: whoever registered this email with a password never proved
        // they own it, and the provider just did. Everything that registrant chose is discarded,
        // and the wiped hash locks their password out for good.
        if (!user.verified) {
            await tx.$executeRaw`
                UPDATE users
                SET password_hash = NULL, display_name = ${profile.displayName},
                    email_verified_at = now()
                WHERE id = ${user.id}::uuid
            `;
        }

        await linkProvider(tx, user.id, profile);
        return user.id;
    });
};

/**
 * Finishes a login and returns a new refresh token for the cookie. Every check that needs no
 * network (flow cookie, state, provider error) runs before the code is sent anywhere.
 */
export const completeOAuth = async (
    provider: ProviderName,
    query: OAuthCallbackQuery,
    flowCookie: string | undefined,
): Promise<string> => {
    const flow = readFlow(flowCookie);

    // A match proves this browser started the attempt, which blocks login CSRF: an attacker
    // cannot make a victim's browser complete the attacker's own login.
    if (!safeEqual(flow.state, query.state)) {
        const message = 'Sign-in state does not match; start again';
        throw callbackRejected('state', 'state_mismatch', message);
    }

    if (query.error !== undefined || query.code === undefined) {
        const reason = query.error ?? 'missing_code';
        throw callbackRejected('error', reason, 'Sign-in was cancelled or refused at the provider');
    }

    const profile = await fetchProfile(provider, query.code, flow);

    // Linking on an unverified email would hand an account to anyone who typed its address.
    if (!profile.emailVerified) {
        throw emailNotVerified();
    }

    const userId = await findOrLinkUser(profile);
    const user = await getCurrentUser(userId);

    if (user.organization?.status === OrgStatus.SUSPENDED) {
        throw new AppError('ORG_SUSPENDED', 'Your organization is suspended', 403);
    }

    logger.info({ userId, provider }, 'OAuth sign-in completed');
    return issueRefreshToken(userId);
};
