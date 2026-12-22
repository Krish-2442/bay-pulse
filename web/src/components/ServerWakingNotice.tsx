import { LoaderCircle } from 'lucide-react';
import { useSyncExternalStore } from 'react';

import { isServerWaking, subscribeServerWaking } from '../lib/apiClient';

// The live region stays mounted so screen readers announce the toast when it appears
export function ServerWakingNotice() {
    const isWaking = useSyncExternalStore(subscribeServerWaking, isServerWaking);

    return (
        <div
            aria-live="polite"
            className="pointer-events-none fixed right-4 bottom-4 z-50 flex max-w-sm flex-col gap-2"
        >
            {isWaking && (
                <div className="pointer-events-auto flex gap-2.5 rounded-lg border border-line bg-elevated px-3.5 py-2.5 shadow-md">
                    <LoaderCircle
                        className="mt-0.5 size-4 shrink-0 text-accent-ink motion-safe:animate-spin"
                        aria-hidden="true"
                    />
                    <div className="flex flex-col gap-0.5">
                        <p className="text-body font-semibold text-ink-1">Waking the server</p>
                        <p className="text-meta text-ink-2">
                            BayPulse was idle and is starting up. Your request is retried
                            automatically for up to a minute.
                        </p>
                    </div>
                </div>
            )}
        </div>
    );
}
