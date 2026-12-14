import type { StreamStatus } from '../../lib/useEventStream';
import { useNow } from './useNow';

interface LiveIndicatorProps {
    status: StreamStatus;
    lastUpdatedAt: number | null;
}

function ageText(lastUpdatedAt: number | null, nowMs: number): string {
    if (lastUpdatedAt === null) {
        return 'waiting for data';
    }

    const seconds = Math.max(0, Math.floor((nowMs - lastUpdatedAt) / 1000));

    if (seconds < 60) {
        return `updated ${seconds} s ago`;
    }

    return `updated ${Math.floor(seconds / 60)} min ago`;
}

function dotClass(status: StreamStatus): string {
    switch (status) {
        case 'live':
            return 'bg-at-dock';
        case 'reconnecting':
            return 'bg-delayed';
        case 'connecting':
        case 'unavailable':
            return 'bg-line-strong';
    }
}

function statusText(status: StreamStatus): string {
    switch (status) {
        case 'live':
            return 'Live';
        case 'connecting':
            return 'Connecting';
        case 'reconnecting':
            return 'Reconnecting';
        case 'unavailable':
            return 'Live updates off';
    }
}

// Ticks on its own each second, so the age text moves without re-rendering the whole board.
// Only the status word is a live region: announcing the age every second would flood a screen reader.
export function LiveIndicator({ status, lastUpdatedAt }: LiveIndicatorProps) {
    const nowMs = useNow(1_000);

    return (
        <p className="inline-flex items-center gap-2 text-meta text-ink-2">
            <span className={`size-1.5 rounded-full ${dotClass(status)}`} aria-hidden="true" />
            <span aria-live="polite">{statusText(status)}</span>
            <span className="tabular-nums">· {ageText(lastUpdatedAt, nowMs)}</span>
        </p>
    );
}
