import { useMutation } from '@tanstack/react-query';
import { LogOut, OctagonPause } from 'lucide-react';
import { Navigate } from 'react-router';

import { Button } from '../../components/Button';
import { AuthLayout } from './AuthLayout';
import { signOut, useSession } from './sessionStore';

export function SuspendedPage() {
    const session = useSession();
    const signOutMutation = useMutation({ mutationFn: signOut });

    if (session.status !== 'suspended') {
        return <Navigate to="/" replace />;
    }

    const organizationName = session.user?.organization?.name ?? 'Your organization';

    return (
        <AuthLayout title="Organization suspended">
            <div className="flex gap-3">
                <OctagonPause className="mt-0.5 size-5 shrink-0 text-ink-1" strokeWidth={1.75} />
                <p className="text-body text-ink-2">
                    {organizationName} has been suspended by a BayPulse platform administrator, and
                    every active session was signed out. Contact your administrator to restore
                    access.
                </p>
            </div>
            <Button
                variant="secondary"
                icon={<LogOut className="size-4" />}
                isLoading={signOutMutation.isPending}
                onClick={() => signOutMutation.mutate()}
            >
                Sign out
            </Button>
        </AuthLayout>
    );
}
