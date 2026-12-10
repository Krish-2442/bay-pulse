/** One parsed SSE block: an event with its data, a retry hint, or a comment. */
export interface SseFrame {
    event: string | null;
    data: string | null;
    retry: number | null;
    comment: string | null;
}

export interface SseClient {
    status: number;
    contentType: string | null;
    /** The next frame, or null once the server ended the stream. */
    nextFrame: (timeoutMs?: number) => Promise<SseFrame | null>;
    /** Skips frames until one with this event name arrives; returns its parsed JSON data. */
    nextEvent: (event: string, timeoutMs?: number) => Promise<unknown>;
    close: () => void;
}

const parseFrame = (block: string): SseFrame => {
    const frame: SseFrame = { event: null, data: null, retry: null, comment: null };

    for (const line of block.split('\n')) {
        if (line.startsWith(':')) {
            frame.comment = line.slice(1).trim();
        } else if (line.startsWith('event: ')) {
            frame.event = line.slice('event: '.length);
        } else if (line.startsWith('data: ')) {
            const value = line.slice('data: '.length);
            frame.data = frame.data === null ? value : `${frame.data}\n${value}`;
        } else if (line.startsWith('retry: ')) {
            frame.retry = Number(line.slice('retry: '.length));
        }
    }

    return frame;
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
            () => reject(new Error(`No SSE frame within ${timeoutMs} ms`)),
            timeoutMs,
        );
    });

    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
};

/** Opens a stream with fetch and reads it frame by frame, the way EventSource does. */
export const openSseClient = async (url: string): Promise<SseClient> => {
    const controller = new AbortController();
    const response = await fetch(url, {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
    });

    if (response.body === null) {
        throw new Error('The stream response has no body');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let ended = false;

    const nextFrame = async (timeoutMs = 3_000): Promise<SseFrame | null> => {
        while (!buffer.includes('\n\n')) {
            if (ended) {
                return null;
            }

            const chunk = await withTimeout(reader.read(), timeoutMs);

            if (chunk.done) {
                ended = true;
            } else {
                buffer += decoder.decode(chunk.value, { stream: true });
            }
        }

        const end = buffer.indexOf('\n\n');
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);

        return parseFrame(block);
    };

    const nextEvent = async (event: string, timeoutMs = 3_000): Promise<unknown> => {
        for (let skipped = 0; skipped < 20; skipped += 1) {
            const frame = await nextFrame(timeoutMs);

            if (frame === null) {
                throw new Error(`Stream ended before a "${event}" event`);
            }

            if (frame.event === event && frame.data !== null) {
                return JSON.parse(frame.data);
            }
        }

        throw new Error(`No "${event}" event within 20 frames`);
    };

    return {
        status: response.status,
        contentType: response.headers.get('content-type'),
        nextFrame,
        nextEvent,
        close: () => controller.abort(),
    };
};
