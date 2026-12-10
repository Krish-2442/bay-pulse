import { useMutation } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { api } from '../../lib/apiClient';
import { AuthLayout, LINK_CLASSES } from './AuthLayout';
import { loginPathWithNext } from './navigation';
import { reloadSession, useSession } from './sessionStore';

export function AcceptInvitationPage() {
    const location = useLocation();
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token') ?? '';
    const session = useSession();

    // Like onboarding: the joined org and role only reach the JWT after a rotation
    const accept = useMutation({
        mutationFn: async () => {
            await api.post('/api/v1/invitations/accept', { body: { token } });
            await reloadSession();
        },
    });

    if (accept.isSuccess) {
        return <Navigate to="/" replace />;
    }

    if (session.status === 'suspended') {
        return <Navigate to="/suspended" replace />;
    }

    if (session.status !== 'authenticated' || session.user === null) {
        return <Navigate to={loginPathWithNext(location.pathname, location.search)} replace />;
    }

    if (token === '') {
        return (
            <AuthLayout title="Invitation link not valid">
                <FormAlert tone="danger" title="This link is missing its invitation token." />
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
