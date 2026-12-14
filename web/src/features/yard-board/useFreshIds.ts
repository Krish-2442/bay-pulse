import { useCallback, useEffect, useRef, useState } from 'react';

// Matches --dur-settle / --dur-settle-static in tokens.css: under reduced motion the wash is static
const SETTLE_MS = 2_400;
const SETTLE_STATIC_MS = 6_000;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

interface FreshIds {
    freshIds: ReadonlySet<string>;
    markFresh: (id: string) => void;
}

function settleDelay(): number {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches ? SETTLE_STATIC_MS : SETTLE_MS;
}

/**
 * Ids that changed live a moment ago. Elements add `sse-fresh` while their id is in the set; the id
 * leaves after the settle time, so the class is removed and a later update can replay the wash.
 */
export function useFreshIds(): FreshIds {
    const [freshIds, setFreshIds] = useState<ReadonlySet<string>>(() => new Set());
    const timers = useRef(new Map<string, number>());

    useEffect(() => {
        const pending = timers.current;

        return () => {
            for (const timer of pending.values()) {
                window.clearTimeout(timer);
            }

            pending.clear();
        };
    }, []);

    const markFresh = useCallback((id: string) => {
        const previous = timers.current.get(id);

        if (previous !== undefined) {
            window.clearTimeout(previous);
        }

        setFreshIds((current) => new Set(current).add(id));

        const timer = window.setTimeout(() => {
            timers.current.delete(id);
            setFreshIds((current) => {
                const next = new Set(current);
                next.delete(id);
                return next;
            });
        }, settleDelay());

        timers.current.set(id, timer);
    }, []);

    return { freshIds, markFresh };
}
