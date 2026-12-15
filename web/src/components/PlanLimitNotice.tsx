import { Lock } from 'lucide-react';
import { useId } from 'react';

import { ApiError } from '../lib/apiClient';
import { Button } from './Button';

export function isPlanLimitError(error: unknown): error is ApiError {
    return error instanceof ApiError && error.status === 402;
}

interface PlanLimitNoticeProps {
    error: ApiError;
}

// A Free-plan cap is a product boundary, not a failure: a calm panel with the real limits
export function PlanLimitNotice({ error }: PlanLimitNoticeProps) {
    const noteId = useId();

    return (
        <div role="status" className="flex gap-3 rounded-lg border border-line bg-sunken p-4">
            <Lock className="mt-0.5 size-4 shrink-0 text-accent-ink" aria-hidden="true" />
            <div className="flex flex-col items-start gap-1">
                <p className="text-body font-semibold text-ink-1">Free plan limit reached</p>
                <p className="text-body text-ink-2">{error.message}</p>
                <p className="text-body text-ink-2">
                    The Free plan includes 1 facility and 4 active dock doors. Pro removes both
                    caps, opens bookings 30 days ahead instead of 7 and raises the request limit
                    from 60 to 600 a minute.
                </p>
                <Button className="mt-2" disabled aria-describedby={noteId}>
                    Upgrade to Pro
                </Button>
                <p id={noteId} className="text-meta text-ink-3">
                    Online upgrades open with the billing page.
                </p>
            </div>
        </div>
    );
}
