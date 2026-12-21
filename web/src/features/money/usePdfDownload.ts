import { useEffect, useRef, useState } from 'react';

import { ApiError } from '../../lib/apiClient';

// 200 carries a presigned link; 202 ({ status: 'GENERATING' }) means the worker is still rendering.
// Structural, so receipts, statements and gate passes (each with its own schema name) all fit.
export type DocumentLink = { url: string } | { status: string };

export type PdfDownloadState =
    | { phase: 'idle' }
    | { phase: 'working'; isGenerating: boolean }
    | { phase: 'missing' }
    | { phase: 'gave-up' }
    | { phase: 'failed'; error: unknown };

export interface PdfDownload {
    state: PdfDownloadState;
    start: (request: () => Promise<DocumentLink>) => Promise<void>;
    reset: () => void;
}

// About 30 seconds in total before we stop asking
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 8_000, 8_000];
const IDLE: PdfDownloadState = { phase: 'idle' };

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
        window.setTimeout(resolve, ms);
    });
}

function isStatementMissing(error: unknown): boolean {
    return error instanceof ApiError && error.code === 'STATEMENT_NOT_FOUND';
}

/**
 * Gate passes, receipts and statements. A ready PDF is opened by navigation, never fetch(), so the
 * browser downloads straight from storage and the bucket needs no CORS rules.
 */
export function usePdfDownload(): PdfDownload {
    const [state, setState] = useState<PdfDownloadState>(IDLE);
    // Bumped by every new start and on unmount, so a stale loop stops touching state
    const runRef = useRef(0);

    useEffect(() => {
        return () => {
            runRef.current += 1;
        };
    }, []);

    async function start(request: () => Promise<DocumentLink>): Promise<void> {
        runRef.current += 1;
        const run = runRef.current;
        setState({ phase: 'working', isGenerating: false });

        for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
            let link: DocumentLink;

            try {
                link = await request();
            } catch (error) {
                if (runRef.current === run) {
                    setState(
                        isStatementMissing(error)
                            ? { phase: 'missing' }
                            : { phase: 'failed', error },
                    );
                }
                return;
            }

            if (runRef.current !== run) {
                return;
            }

            if ('url' in link) {
                setState(IDLE);
                window.location.assign(link.url);
                return;
            }

            if (attempt === RETRY_DELAYS_MS.length) {
                break;
            }

            setState({ phase: 'working', isGenerating: true });
            await wait(RETRY_DELAYS_MS[attempt] ?? 8_000);

            if (runRef.current !== run) {
                return;
            }
        }

        setState({ phase: 'gave-up' });
    }

    function reset(): void {
        runRef.current += 1;
        setState(IDLE);
    }

    return { state, start, reset };
}
