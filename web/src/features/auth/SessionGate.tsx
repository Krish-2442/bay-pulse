import { LoaderCircle, RefreshCw, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Outlet } from 'react-router';

import { Button } from '../../components/Button';
import { AuthLayout } from './AuthLayout';
import { bootstrapSession, useSession } from './sessionStore';

// A healthy API answers the boot refresh well under this; anything slower is usually a cold start
const SLOW_BOOT_MS = 4_000;

function RestoringSession() {
    const [isSlow, setIsSlow] = useState(false);

    useEffect(() => {
        const timer = window.setTimeout(() => setIsSlow(true), SLOW_BOOT_MS);
        return () => window.clearTimeout(timer);
    }, []);

    return (
        <div className="flex min-h-dvh items-center justify-center bg-canvas px-4 text-ink-2">
            <div className="flex max-w-sm flex-col items-center gap-1 text-center" role="status">
                <p className="flex items-center gap-2 text-body">
                    <LoaderCircle className="size-4 motion-safe:animate-spin" />
                    {isSlow ? 'Waking the server...' : 'Restoring your session...'}
                </p>
                {isSlow && (
                    <p className="text-meta text-ink-3">
                        BayPulse was idle and is starting up. This can take up to a minute.
                    </p>
                )}
            </div>
        </div>
    );
}

// Root layout: no route renders until the boot-time silent refresh has settled
export function SessionGate() {
    const session = useSession();

    if (session.status === 'loading') {
        return <RestoringSession />;
    }

    if (session.status === 'unavailable') {
        return (
            <AuthLayout title="BayPulse is unreachable">
                <div className="flex gap-3">
                    <WifiOff className="mt-0.5 size-5 shrink-0 text-delayed" strokeWidth={1.75} />
                    <p className="text-body text-ink-2">{session.notice}</p>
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
