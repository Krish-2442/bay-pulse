import { Lock } from 'lucide-react';
import { useNavigate } from 'react-router';

import { useSession } from '../features/auth/sessionStore';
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
    const { user } = useSession();
    const navigate = useNavigate();
    // Only operator admins can open the billing page; everyone else is pointed at them
    const canUpgrade = user?.role === 'OPERATOR_ADMIN';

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
                {canUpgrade ? (
                    <Button className="mt-2" onClick={() => void navigate('/settings/billing')}>
                        Upgrade to Pro
                    </Button>
                ) : (
                    <p className="mt-1 text-meta text-ink-3">
                        Ask your operator admin to upgrade to Pro.
                    </p>
                )}
            </div>
        </div>
    );
}
