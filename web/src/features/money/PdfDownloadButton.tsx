import { Download } from 'lucide-react';

import { Button } from '../../components/Button';
import { ApiError } from '../../lib/apiClient';
import { usePdfDownload } from './usePdfDownload';
import type { DocumentLink, PdfDownloadState } from './usePdfDownload';

interface PdfDownloadButtonProps {
    label: string;
    request: () => Promise<DocumentLink>;
}

function problemFor(state: PdfDownloadState): { message: string; requestId: string | null } | null {
    if (state.phase === 'gave-up') {
        return {
            message: 'The PDF is taking longer than usual. Try again in a minute.',
            requestId: null,
        };
    }

    if (state.phase !== 'failed') {
        return null;
    }

    if (state.error instanceof ApiError) {
        return { message: state.error.message, requestId: state.error.requestId };
    }

    return { message: 'The download could not start. Try again.', requestId: null };
}

/** Receipt and gate-pass downloads: compact enough for a table row or a drawer. */
export function PdfDownloadButton({ label, request }: PdfDownloadButtonProps) {
    const { state, start } = usePdfDownload();
    const isWorking = state.phase === 'working';
    const isGenerating = state.phase === 'working' && state.isGenerating;
    const problem = problemFor(state);

    return (
        <div className="flex flex-col items-start gap-1">
            <Button
                variant="secondary"
                isLoading={isWorking}
                onClick={() => void start(request)}
                icon={<Download className="size-4" aria-hidden="true" />}
            >
                {isGenerating ? 'Generating PDF...' : label}
            </Button>
            {problem !== null && (
                <p role="alert" className="max-w-xs text-meta text-error">
                    {problem.message}
                    {problem.requestId !== null && (
                        <span className="block font-mono break-all">
                            Request ID {problem.requestId}
                        </span>
                    )}
                </p>
            )}
        </div>
    );
}
