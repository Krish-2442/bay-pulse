import { LoaderCircle, RefreshCw, WifiOff } from 'lucide-react';
import { Outlet } from 'react-router';

import { Button } from '../../components/Button';
import { AuthLayout } from './AuthLayout';
import { bootstrapSession, useSession } from './sessionStore';

// Root layout: no route renders until the boot-time silent refresh has settled
export function SessionGate() {
    const session = useSession();

    if (session.status === 'loading') {
        return (
            <div className="flex min-h-dvh items-center justify-center bg-canvas text-fg-muted">
                <p className="flex items-center gap-2 text-sm" role="status">
                    <LoaderCircle className="size-4 animate-spin" />
                    Restoring your session...
                </p>
            </div>
        );
    }

    if (session.status === 'unavailable') {
        return (
            <AuthLayout title="BayPulse is unreachable">
                <div className="flex gap-3">
                    <WifiOff
                        className="mt-0.5 size-5 shrink-0 text-warning-fg"
                        strokeWidth={1.75}
                    />
                    <p className="text-sm text-fg-muted">{session.notice}</p>
                </div>
                <Button
                    variant="secondary"
                    icon={<RefreshCw className="size-4" />}
                    onClick={() => void bootstrapSession()}
                >
                    Try again
                </Button>
            </AuthLayout>
        );
    }

    return <Outlet />;
}
