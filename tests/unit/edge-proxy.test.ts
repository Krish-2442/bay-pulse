import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { proxyToApi } from '../../web/edge/apiProxy.js';

const SITE = 'https://site.example';
const EDGE_ENV = {
    API_UPSTREAM: 'https://api.example',
    EDGE_PROXY_SECRET: 'edge-secret-edge-secret-edge-secret',
};

const answerWith = (response: Response) => vi.fn<typeof fetch>(async () => response);

const refuseConnection = () => {
    return vi.fn<typeof fetch>(async () => {
        throw new TypeError('connection refused');
    });
};

describe('edge proxy requests', () => {
    it('forwards method, path, query and exact body, and leaves redirects to the browser', async () => {
        const upstream = answerWith(new Response('{}', { status: 200 }));
        const body = '{"pallets":  12}';
        const request = new Request(`${SITE}/api/v1/appointments?limit=5`, {
            method: 'POST',
            body,
        });

        await proxyToApi({ request, env: EDGE_ENV }, upstream);
        const [url, init] = upstream.mock.calls[0] ?? [];

        expect(url).toBe('https://api.example/api/v1/appointments?limit=5');
        expect(init?.method).toBe('POST');
        expect(init?.redirect).toBe('manual');
        expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe(body);
    });

    it('states the visitor address itself and drops one sent by the visitor', async () => {
        const upstream = answerWith(new Response(null, { status: 204 }));
        const request = new Request(`${SITE}/api/v1/me`, {
            headers: {
                'CF-Connecting-IP': '203.0.113.7',
                'X-Edge-Client-IP': '198.51.100.1',
                'X-Edge-Secret': 'guess',
            },
        });
        const withoutIp = new Request(`${SITE}/api/v1/me`, {
            headers: { 'X-Edge-Client-IP': '198.51.100.1' },
        });

        await proxyToApi({ request, env: EDGE_ENV }, upstream);
        await proxyToApi({ request: withoutIp, env: EDGE_ENV }, upstream);
        const first = new Headers(upstream.mock.calls[0]?.[1]?.headers);
        const second = new Headers(upstream.mock.calls[1]?.[1]?.headers);

        expect(first.get('X-Edge-Client-IP')).toBe('203.0.113.7');
        expect(first.get('X-Edge-Secret')).toBe(EDGE_ENV.EDGE_PROXY_SECRET);
        expect(second.has('X-Edge-Client-IP')).toBe(false);
    });
});

describe('edge proxy answers', () => {
    it('keeps a redirect and each of its cookies separate', async () => {
        const headers = new Headers({ Location: SITE });
        headers.append('Set-Cookie', 'oauth_flow=; Path=/api/v1/auth/oauth/google; HttpOnly');
        headers.append('Set-Cookie', 'rt=abc; Path=/api/v1/auth; HttpOnly; SameSite=Strict');
        const upstream = answerWith(new Response(null, { status: 302, headers }));
        const request = new Request(`${SITE}/api/v1/auth/oauth/google/callback?code=x`);

        const response = await proxyToApi({ request, env: EDGE_ENV }, upstream);

        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe(SITE);
        expect(response.headers.getSetCookie()).toEqual(headers.getSetCookie());
    });

    it('passes on the first live event while the stream is still open', async () => {
        const events = new ReadableStream<Uint8Array>({
            start: (controller) => {
                // Never closed: a proxy that waited for the end would hang this test.
                controller.enqueue(new TextEncoder().encode('event: ready\n\n'));
            },
        });
        const upstream = answerWith(
            new Response(events, { headers: { 'Content-Type': 'text/event-stream' } }),
        );
        const request = new Request(`${SITE}/api/v1/stream/org?ticket=t`);

        const response = await proxyToApi({ request, env: EDGE_ENV }, upstream);
        const reader = response.body?.getReader();
        const chunk = await reader?.read();

        expect(response.headers.get('Content-Type')).toBe('text/event-stream');
        expect(new TextDecoder().decode(chunk?.value)).toBe('event: ready\n\n');
        await reader?.cancel();
    });

    it('answers 502 in a shape the web app reads as "server waking up"', async () => {
        const request = new Request(`${SITE}/api/v1/me`);

        const response = await proxyToApi({ request, env: EDGE_ENV }, refuseConnection());
        const body = (await response.json()) as Record<string, unknown>;

        expect(response.status).toBe(502);
        // An `error` object would look like a real API answer and stop the retries.
        expect(body).not.toHaveProperty('error');
    });

    it('answers 504 for a lost refresh, which the web app never resends', async () => {
        const request = new Request(`${SITE}/api/v1/auth/refresh`, { method: 'POST' });

        const response = await proxyToApi({ request, env: EDGE_ENV }, refuseConnection());

        expect(response.status).toBe(504);
    });

    it('answers 503 without calling anything when it is not configured', async () => {
        const upstream = answerWith(new Response('{}'));
        const request = new Request(`${SITE}/api/v1/me`);

        const response = await proxyToApi({ request, env: {} }, upstream);

        expect(response.status).toBe(503);
        expect(upstream).not.toHaveBeenCalled();
    });
});

describe('static page security headers', () => {
    it('allows exactly the inline theme script that index.html contains', () => {
        const html = readFileSync('web/index.html', 'utf8');
        const headers = readFileSync('web/public/_headers', 'utf8');
        const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
        const hash = createHash('sha256').update(script).digest('base64');

        expect(script).toContain('bp:theme');
        expect(headers).toContain(`'sha256-${hash}'`);
        expect(headers).toContain('https://checkout.razorpay.com');
    });
});
