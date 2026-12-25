import type { components, paths } from './apiSchema';

type Schemas = components['schemas'];

export type CurrentUser = Schemas['CurrentUser'];
export type Organization = Schemas['Organization'];
export type Session = Schemas['Session'];
export type UserRole = NonNullable<CurrentUser['role']>;
export type ValidationIssue = Schemas['ValidationIssue'];
export type ApiErrorCode = Schemas['ErrorEnvelope']['error']['code'];
export type ClientErrorCode = 'NETWORK_ERROR' | 'TIMEOUT' | 'SERVER_WAKING' | 'UNEXPECTED_RESPONSE';
export type AuthFailureReason = 'SESSION_EXPIRED' | 'ORG_SUSPENDED';

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

// none: fail at once · waking: resend while a gateway says the API is still booting ·
// refresh: resend only answers that never reached the API
type RetryPolicy = 'none' | 'waking' | 'refresh';

// Helpers that read types out of the generated OpenAPI schema: PathWith<M> is every path that has
// method M, JsonBodyOf is an operation's JSON request body, and SuccessDataOf is the `data` field
// of its 2xx response
type PathWith<M extends HttpMethod> = {
    [P in keyof paths]: paths[P][M] extends undefined ? never : P;
}[keyof paths];

type OperationAt<P extends keyof paths, M extends HttpMethod> = Exclude<paths[P][M], undefined>;

type JsonBodyOf<Operation> = Operation extends {
    requestBody: { content: { 'application/json': infer Body } };
}
    ? Body
    : never;

type SuccessStatus = 200 | 201 | 202 | 204;

type DataOf<ResponseSpec> = ResponseSpec extends {
    content: { 'application/json': { data: infer Data } };
}
    ? Data
    : undefined;

type SuccessDataOf<Operation> = Operation extends { responses: infer Responses }
    ? DataOf<Responses[Extract<keyof Responses, SuccessStatus>]>
    : never;

export interface RequestOptions<Body> {
    body?: Body;
    pathParams?: Record<string, string>;
    query?: Record<string, string | number | undefined>;
    idempotencyKey?: string;
    // Public auth endpoints send no bearer token and never trigger refresh-and-retry
    anonymous?: boolean;
}

type AuthFailureListener = (reason: AuthFailureReason) => void;

const REFRESH_PATH = '/api/v1/auth/refresh';
const LOGIN_PATH = '/api/v1/auth/login';
const REFRESH_LOCK_NAME = 'baypulse-auth-refresh';

// A free-tier host can take up to a minute to boot after idling
const WAKE_BUDGET_MS = 75_000;
const WAKE_RETRY_DELAYS_MS = [2_000, 4_000, 8_000];
const WAKE_MAX_ATTEMPTS = 12;
const WAKING_MESSAGE = 'BayPulse is starting up. Try again in a moment.';
// What Vite, Cloudflare or Render answers while nothing is listening behind it yet
const GATEWAY_STATUSES = [500, 502, 503, 504, 520, 521, 522, 523, 524];
// The edge refused these before the API saw them; after a 504 or a timeout the API may already
// have rotated the cookie, and sending the old one again would revoke the whole session
const REFRESH_RETRY_STATUSES = [502, 503, 521, 522, 523];

// The access token lives only in this module's memory: no script-readable storage, and a reload re-mints it from the HttpOnly rt cookie
let accessToken: string | null = null;
let refreshInFlight: Promise<Session | null> | null = null;
const authFailureListeners = new Set<AuthFailureListener>();

let wakingRequests = 0;
const wakingListeners = new Set<() => void>();

export class ApiError extends Error {
    readonly status: number;
    readonly code: ApiErrorCode | ClientErrorCode;
    readonly details: unknown;
    readonly requestId: string | null;
    readonly issues: ValidationIssue[];

    constructor(
        status: number,
        code: ApiErrorCode | ClientErrorCode,
        message: string,
        details: unknown = undefined,
        requestId: string | null = null,
    ) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.details = details;
        this.requestId = requestId;
        this.issues = readValidationIssues(code, details);
    }

    // Login and refresh return 403 FORBIDDEN with details.reason EMAIL_NOT_VERIFIED or ORG_SUSPENDED
    get reason(): string | null {
        if (typeof this.details !== 'object' || this.details === null) {
            return null;
        }

        const reason = (this.details as { reason?: unknown }).reason;
        return typeof reason === 'string' ? reason : null;
    }

    issueFor(field: string): string | undefined {
        const issue = this.issues.find((item) => item.location === 'body' && item.path === field);
        return issue?.message;
    }
}

function readValidationIssues(code: string, details: unknown): ValidationIssue[] {
    if (code !== 'VALIDATION_FAILED' || typeof details !== 'object' || details === null) {
        return [];
    }

    const issues = (details as { issues?: unknown }).issues;
    return Array.isArray(issues) ? (issues as ValidationIssue[]) : [];
}

export function isOrgSuspendedError(error: unknown): boolean {
    if (!(error instanceof ApiError)) {
        return false;
    }

    return error.code === 'ORG_SUSPENDED' || error.reason === 'ORG_SUSPENDED';
}

export function fieldError(error: unknown, field: string): string | undefined {
    return error instanceof ApiError ? error.issueFor(field) : undefined;
}

export function newIdempotencyKey(): string {
    return crypto.randomUUID();
}

export function setAccessToken(token: string): void {
    accessToken = token;
}

export function clearAccessToken(): void {
    accessToken = null;
}

export function onAuthFailure(listener: AuthFailureListener): () => void {
    authFailureListeners.add(listener);

    return () => {
        authFailureListeners.delete(listener);
    };
}

/** True while at least one request is waiting for a sleeping server to boot. */
export function isServerWaking(): boolean {
    return wakingRequests > 0;
}

export function subscribeServerWaking(listener: () => void): () => void {
    wakingListeners.add(listener);

    return () => {
        wakingListeners.delete(listener);
    };
}

function changeWakingCount(delta: number): void {
    wakingRequests += delta;

    for (const listener of wakingListeners) {
        listener();
    }
}

function endSession(reason: AuthFailureReason): void {
    accessToken = null;

    for (const listener of authFailureListeners) {
        listener(reason);
    }
}

function isErrorEnvelope(value: unknown): value is Schemas['ErrorEnvelope'] {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    const error = (value as { error?: unknown }).error;
    if (typeof error !== 'object' || error === null) {
        return false;
    }

    const { code, message } = error as { code?: unknown; message?: unknown };
    return typeof code === 'string' && typeof message === 'string';
}

async function readApiError(response: Response): Promise<ApiError> {
    const headerRequestId = response.headers.get('X-Request-ID');
    let payload: unknown = null;

    try {
        payload = await response.json();
    } catch {
        payload = null;
    }

    // Every real API error carries the envelope, so a bare 5xx came from the gateway in front of it
    if (!isErrorEnvelope(payload) && GATEWAY_STATUSES.includes(response.status)) {
        return new ApiError(response.status, 'SERVER_WAKING', WAKING_MESSAGE, undefined, null);
    }

    if (!isErrorEnvelope(payload)) {
        const message = `The server returned an unexpected response (HTTP ${response.status}).`;
        const code = 'UNEXPECTED_RESPONSE';
        return new ApiError(response.status, code, message, undefined, headerRequestId);
    }

    const { code, message, details, requestId } = payload.error;
    return new ApiError(response.status, code, message, details, requestId ?? headerRequestId);
}

async function sendFetch(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    try {
        // Same-origin /api in dev (Vite proxy) and prod (Cloudflare Pages); include keeps the rt cookie flowing either way
        return await fetch(url, {
            ...init,
            credentials: 'include',
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        if (error instanceof DOMException && error.name === 'TimeoutError') {
            const message = 'The BayPulse API took too long to answer. Try again in a moment.';
            throw new ApiError(0, 'TIMEOUT', message);
        }

        const message = 'Cannot reach the BayPulse API. Check your connection and try again.';
        throw new ApiError(0, 'NETWORK_ERROR', message);
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        window.setTimeout(resolve, ms);
    });
}

async function isRetryableAnswer(response: Response, policy: RetryPolicy): Promise<boolean> {
    const statuses = policy === 'refresh' ? REFRESH_RETRY_STATUSES : GATEWAY_STATUSES;

    if (policy === 'none' || !statuses.includes(response.status)) {
        return false;
    }

    const probe = await readApiError(response.clone());
    return probe.code === 'SERVER_WAKING';
}

// A refused connection never reached the API; a timeout might have, so only the first is resent
function isRefusedConnection(error: unknown, policy: RetryPolicy): boolean {
    return policy === 'waking' && error instanceof ApiError && error.code === 'NETWORK_ERROR';
}

/**
 * Sends once, then keeps resending gateway answers at 2, 4, then every 8 seconds until the API is
 * up or the 75 second budget runs out. Real API errors (any status with our envelope) return at once.
 */
async function sendWithRetry(
    url: string,
    init: RequestInit,
    policy: RetryPolicy,
): Promise<Response> {
    const deadline = Date.now() + WAKE_BUDGET_MS;
    let isWaking = false;

    try {
        for (let attempt = 0; attempt < WAKE_MAX_ATTEMPTS; attempt += 1) {
            const delayIndex = Math.min(attempt, WAKE_RETRY_DELAYS_MS.length - 1);
            const delayMs = WAKE_RETRY_DELAYS_MS[delayIndex] ?? 8_000;
            const isLastAttempt = attempt === WAKE_MAX_ATTEMPTS - 1;
            const canWait = !isLastAttempt && Date.now() + delayMs < deadline;
            let response: Response | null = null;

            try {
                response = await sendFetch(url, init, Math.max(deadline - Date.now(), 1));
            } catch (error) {
                if (!canWait || !isRefusedConnection(error, policy)) {
                    throw isWaking ? new ApiError(0, 'SERVER_WAKING', WAKING_MESSAGE) : error;
                }
            }

            if (response !== null) {
                const shouldRetry = canWait && (await isRetryableAnswer(response, policy));

                if (!shouldRetry) {
                    return response;
                }
            }

            if (!isWaking) {
                isWaking = true;
                changeWakingCount(1);
            }

            await sleep(delayMs);
        }
    } finally {
        if (isWaking) {
            changeWakingCount(-1);
        }
    }

    throw new ApiError(0, 'SERVER_WAKING', WAKING_MESSAGE);
}

// Reads and keyed writes are safe to resend; an unkeyed write (cancel, pallets, status) is not
function retryPolicyFor(
    method: HttpMethod,
    path: string,
    options: RequestOptions<unknown>,
): RetryPolicy {
    if (method === 'get' || path === LOGIN_PATH || options.idempotencyKey !== undefined) {
        return 'waking';
    }

    return 'none';
}

function buildUrl(path: string, options: RequestOptions<unknown>): string {
    let url = path;

    for (const [name, value] of Object.entries(options.pathParams ?? {})) {
        url = url.replace(`{${name}}`, encodeURIComponent(value));
    }

    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(options.query ?? {})) {
        if (value !== undefined) {
            search.set(name, String(value));
        }
    }

    const queryString = search.toString();
    return queryString === '' ? url : `${url}?${queryString}`;
}

function buildHeaders(options: RequestOptions<unknown>, token: string | null): Headers {
    const headers = new Headers({ Accept: 'application/json' });

    if (options.body !== undefined) {
        headers.set('Content-Type', 'application/json');
    }

    if (token !== null) {
        headers.set('Authorization', `Bearer ${token}`);
    }

    if (options.idempotencyKey !== undefined) {
        headers.set('Idempotency-Key', options.idempotencyKey);
    }

    return headers;
}

function send(
    method: HttpMethod,
    path: string,
    options: RequestOptions<unknown>,
    token: string | null,
): Promise<Response> {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const init = { method: method.toUpperCase(), headers: buildHeaders(options, token), body };

    return sendWithRetry(buildUrl(path, options), init, retryPolicyFor(method, path, options));
}

async function postRefresh(): Promise<Session | null> {
    const init = { method: 'POST', headers: { Accept: 'application/json' } };
    const response = await sendWithRetry(REFRESH_PATH, init, 'refresh');

    if (response.ok) {
        const payload = (await response.json()) as { data: Session };
        accessToken = payload.data.accessToken;
        return payload.data;
    }

    accessToken = null;

    if (response.status === 401) {
        return null;
    }

    throw await readApiError(response);
}

async function refreshAcrossTabs(): Promise<Session | null> {
    if (!('locks' in navigator)) {
        return postRefresh();
    }

    // Tabs share one rt cookie: the Web Lock makes a second tab wait, then rotate the cookie the first tab already rotated
    const session = await navigator.locks.request(REFRESH_LOCK_NAME, () => postRefresh());
    return session;
}

/**
 * Rotates the refresh cookie and stores the new access token in memory.
 * Resolves null when there is no valid session (401); throws ApiError for 403, 429, 5xx or network failures.
 */
export function refreshSession(): Promise<Session | null> {
    // Single flight: concurrent 401s share one rotation, because sending the same rt twice is treated as reuse and revokes the family
    if (refreshInFlight === null) {
        refreshInFlight = refreshAcrossTabs().finally(() => {
            refreshInFlight = null;
        });
    }

    return refreshInFlight;
}

async function refreshForRetry(): Promise<Session | null> {
    try {
        const session = await refreshSession();

        if (session === null) {
            endSession('SESSION_EXPIRED');
        }

        return session;
    } catch (error) {
        if (isOrgSuspendedError(error)) {
            endSession('ORG_SUSPENDED');
        }

        throw error;
    }
}

async function request<Data>(
    method: HttpMethod,
    path: string,
    options: RequestOptions<unknown>,
): Promise<Data> {
    const isAnonymous = options.anonymous === true;
    let response = await send(method, path, options, isAnonymous ? null : accessToken);

    // One silent refresh per request; the retry reuses the same Idempotency-Key, so a replayed write stays safe
    if (response.status === 401 && !isAnonymous) {
        const session = await refreshForRetry();

        if (session === null) {
            throw await readApiError(response);
        }

        response = await send(method, path, options, session.accessToken);

        if (response.status === 401) {
            endSession('SESSION_EXPIRED');
        }
    }

    if (!response.ok) {
        const error = await readApiError(response);

        if (!isAnonymous && isOrgSuspendedError(error)) {
            endSession('ORG_SUSPENDED');
        }

        throw error;
    }

    if (response.status === 204) {
        return undefined as Data;
    }

    const payload = (await response.json()) as { data: Data };
    return payload.data;
}

export const api = {
    get<P extends PathWith<'get'>>(path: P, options: RequestOptions<never> = {}) {
        return request<SuccessDataOf<OperationAt<P, 'get'>>>('get', path, options);
    },

    post<P extends PathWith<'post'>>(
        path: P,
        options: RequestOptions<JsonBodyOf<OperationAt<P, 'post'>>> = {},
    ) {
        return request<SuccessDataOf<OperationAt<P, 'post'>>>('post', path, options);
    },

    put<P extends PathWith<'put'>>(
        path: P,
        options: RequestOptions<JsonBodyOf<OperationAt<P, 'put'>>> = {},
    ) {
        return request<SuccessDataOf<OperationAt<P, 'put'>>>('put', path, options);
    },

    patch<P extends PathWith<'patch'>>(
        path: P,
        options: RequestOptions<JsonBodyOf<OperationAt<P, 'patch'>>> = {},
    ) {
        return request<SuccessDataOf<OperationAt<P, 'patch'>>>('patch', path, options);
    },

    delete<P extends PathWith<'delete'>>(path: P, options: RequestOptions<never> = {}) {
        return request<SuccessDataOf<OperationAt<P, 'delete'>>>('delete', path, options);
    },
};
