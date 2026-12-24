export interface ProxyEnv {
    API_UPSTREAM?: string;
    EDGE_PROXY_SECRET?: string;
}

export interface ProxyContext {
    request: Request;
    env: ProxyEnv;
}

const REFRESH_PATH = '/api/v1/auth/refresh';

// Not shaped like an API error on purpose: apiClient.ts treats a 5xx without the API's own
// error body as "the server is waking up" and retries it
function gatewayError(status: number, message: string): Response {
    return Response.json(
        { gateway: message },
        { status, headers: { 'Cache-Control': 'no-store' } },
    );
}

function upstreamHeaders(request: Request, secret: string): Headers {
    const headers = new Headers(request.headers);

    // Set or removed every time, so a visitor can never pass these two in from outside
    headers.delete('X-Edge-Client-IP');
    headers.set('X-Edge-Secret', secret);
    // Both describe this hop, so the next one must work out its own
    headers.delete('Host');
    headers.delete('CF-Connecting-IP');

    const visitorIp = request.headers.get('CF-Connecting-IP');

    if (visitorIp !== null) {
        headers.set('X-Edge-Client-IP', visitorIp);
    }

    return headers;
}

function browserHeaders(upstream: Response): Headers {
    const headers = new Headers(upstream.headers);
    const cookies = upstream.headers.getSetCookie();

    // Copied one by one: joining cookies with commas would corrupt them, and the OAuth callback
    // clears one cookie and sets another in the same response
    headers.delete('Set-Cookie');

    for (const cookie of cookies) {
        headers.append('Set-Cookie', cookie);
    }

    return headers;
}

/**
 * Forwards one request to the API, so the browser only ever sees this site. That keeps the
 * SameSite=Strict session cookies first-party without the API and the pages sharing a host.
 */
export async function proxyToApi(
    { request, env }: ProxyContext,
    fetchUpstream: typeof fetch = fetch,
): Promise<Response> {
    if (!env.API_UPSTREAM || !env.EDGE_PROXY_SECRET) {
        return gatewayError(503, 'API_UPSTREAM and EDGE_PROXY_SECRET are not configured');
    }

    const source = new URL(request.url);
    const target = new URL(env.API_UPSTREAM);
    target.pathname = source.pathname;
    target.search = source.search;

    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';

    try {
        const upstream = await fetchUpstream(target.toString(), {
            method: request.method,
            headers: upstreamHeaders(request, env.EDGE_PROXY_SECRET),
            body: hasBody ? await request.arrayBuffer() : undefined,
            // The browser has to follow redirects itself, or OAuth sign-in would run in here
            redirect: 'manual',
        });

        // The body is handed over as a stream, so live updates arrive as they are written
        return new Response(upstream.body, {
            status: upstream.status,
            statusText: upstream.statusText,
            headers: browserHeaders(upstream),
        });
    } catch {
        // A lost refresh may already have rotated the cookie. The client never resends after a
        // 504, and sending the old cookie twice would sign the user out everywhere
        const status = source.pathname === REFRESH_PATH ? 504 : 502;
        return gatewayError(status, 'The API could not be reached');
    }
}
