export const SSE_HEADERS: Record<string, string> = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    // no-transform stops a proxy from compressing the stream, which would hold events back.
    'Cache-Control': 'no-cache, no-transform',
    // Nginx-style proxies buffer responses unless told otherwise; Caddy uses flush_interval -1.
    'X-Accel-Buffering': 'no',
    // A stream owns its connection: once it ends the socket closes instead of idling, so a
    // draining server.close() never waits for it.
    Connection: 'close',
};

/** A comment line: browsers ignore it, proxies see bytes and keep an idle stream open. */
export const SSE_KEEP_ALIVE = ': keep-alive\n\n';

/** Tells an EventSource how long to wait before reconnecting once this stream ends. */
export const sseRetry = (delayMs: number): string => `retry: ${delayMs}\n\n`;

/**
 * One named event. A blank line ends an event, so every line of the payload gets its own
 * `data:` prefix (the browser joins them back with newlines). JSON.stringify never emits a raw
 * newline, so a JSON payload always fits on one line.
 */
export const formatSseEvent = (type: string, data: string): string => {
    const dataLines = data
        .split('\n')
        .map((line) => `data: ${line}`)
        .join('\n');

    return `event: ${type}\n${dataLines}\n\n`;
};
