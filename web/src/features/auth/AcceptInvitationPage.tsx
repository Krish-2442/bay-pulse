import { useMutation } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { api, ApiError } from '../../lib/apiClient';
import { AuthLayout, LINK_CLASSES } from './AuthLayout';
import { loginPathWithNext } from './navigation';
import { clearPendingInvitation, rememberInvitation } from './pendingInvitation';
import { reloadSession, useSession } from './sessionStore';

export function AcceptInvitationPage() {
    const location = useLocation();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token') ?? '';
    const session = useSession();
    const [arrivedSignedOut] = useState(session.status === 'anonymous');

    useEffect(() => {
        if (session.status !== 'anonymous') {
            return;
        }

        if (arrivedSignedOut) {
            rememberInvitation(token);
        }
        void navigate(loginPathWithNext(location.pathname, location.search), { replace: true });
    }, [arrivedSignedOut, location.pathname, location.search, navigate, session.status, token]);

    // Like onboarding: the joined org and role only reach the JWT after a rotation
    const accept = useMutation({
        mutationFn: async () => {
            try {
                await api.post('/api/v1/invitations/accept', { body: { token } });
            } catch (error) {
                if (error instanceof ApiError && (error.status === 400 || error.status === 404)) {
                    clearPendingInvitation(token);
                }
                throw error;
            }

            clearPendingInvitation(token);
            await reloadSession();
        },
    });

    if (accept.isSuccess && session.status === 'authenticated') {
        return <Navigate to="/" replace />;
    }

    if (session.status === 'suspended') {
        return <Navigate to="/suspended" replace />;
    }

    if (session.status !== 'authenticated' || session.user === null) {
        return null;
    }

    const expired = accept.error instanceof ApiError && [400, 404].includes(accept.error.status);
    if (token === '' || expired) {
        return (
            <AuthLayout title="Invitation link not valid">
                <FormAlert
                    tone="danger"
                    title="This invitation is invalid, already used or expired."
                />
                <Link to="/" className={LINK_CLASSES}>
                    Continue to BayPulse
                </Link>
            </AuthLayout>
        );
    }

    const { user } = session;

    if (user.organization !== null) {
        const membership = `You already belong to ${user.organization.name}.`;

        return (
            <AuthLayout title="Already in an organization">
                <FormAlert tone="warning" title={membership}>
                    An admin there must remove you before you can join another organization.
                </FormAlert>
                <Link to="/" className={`text-body ${LINK_CLASSES}`}>
                    Go to BayPulse
                </Link>
            </AuthLayout>
        );
    }

    return (
        <AuthLayout
            title="Join your team"
            description={`The invitation must have been sent to ${user.email}.`}
        >
            <ApiErrorAlert error={accept.error} />
            {accept.error instanceof ApiError && accept.error.status === 403 && (
                <Link to="/onboarding" className={LINK_CLASSES}>
                    Back to account setup
                </Link>
            )}
            <Button
                icon={<UserPlus className="size-4" />}
                isLoading={accept.isPending}
                onClick={() => accept.mutate()}
            >
                Accept invitation
            </Button>
        </AuthLayout>
    );
}
