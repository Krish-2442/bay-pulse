import { useMutation } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { api, ApiError, type CurrentUser } from '../../lib/apiClient';
import { AuthLayout, LINK_CLASSES } from './AuthLayout';
import { loginPathWithNext } from './navigation';
import { clearPendingInvitation, rememberInvitation } from './pendingInvitation';
import { reloadSession, type SessionSnapshot, useSession } from './sessionStore';

interface AcceptedInvitation {
    token: string;
    member: CurrentUser;
}

export async function finishInvitation(
    token: string,
    accepted: AcceptedInvitation | null,
    markAccepted: (invitation: AcceptedInvitation) => void,
): Promise<void> {
    if (accepted?.token !== token) {
        try {
            const member = await api.post('/api/v1/invitations/accept', { body: { token } });
            clearPendingInvitation(token);
            markAccepted({ token, member });
        } catch (error) {
            if (error instanceof ApiError && (error.status === 400 || error.status === 404)) {
                clearPendingInvitation(token);
            }
            throw error;
        }
    }

    await reloadSession({ afterInvitation: true });
}

export function invitationDestination(session: SessionSnapshot, member: CurrentUser) {
    if (session.status === 'anonymous') {
        return '/login';
    }

    const user = session.user;
    if (
        session.status === 'authenticated' &&
        user?.id === member.id &&
        user.organization !== null &&
        user.organization.id === member.organization?.id &&
        user.role !== null &&
        user.role === member.role
    ) {
        return '/';
    }

    return null;
}

function RetrySession({ retryAt, onRetry }: { retryAt: number; onRetry: () => void }) {
    const [now, setNow] = useState(Date.now);
    const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));

    useEffect(() => {
        if (seconds === 0) {
            return;
        }

        const timer = window.setTimeout(() => setNow(Date.now()), 1000);
        return () => window.clearTimeout(timer);
    }, [seconds]);

    return (
        <Button variant="secondary" disabled={seconds > 0} onClick={onRetry}>
            {seconds > 0 ? `Retry in ${seconds}s` : 'Retry'}
        </Button>
    );
}

export function AcceptInvitationPage() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token') ?? '';
    return <InvitationForm key={token} token={token} />;
}

function InvitationForm({ token }: { token: string }) {
    const location = useLocation();
    const navigate = useNavigate();
    const session = useSession();
    const [arrivedSignedOut] = useState(session.status === 'anonymous');
    const [accepted, setAccepted] = useState<AcceptedInvitation | null>(null);
    const [retryAt, setRetryAt] = useState(0);

    useEffect(() => {
        if (session.status !== 'anonymous' || accepted !== null) {
            return;
        }

        if (arrivedSignedOut) {
            rememberInvitation(token);
        }
        void navigate(loginPathWithNext(location.pathname, location.search), { replace: true });
    }, [
        accepted,
        arrivedSignedOut,
        location.pathname,
        location.search,
        navigate,
        session.status,
        token,
    ]);

    const accept = useMutation({
        mutationFn: () => finishInvitation(token, accepted, setAccepted),
        onError: (error) => {
            if (error instanceof ApiError && error.status === 429) {
                setRetryAt(Date.now() + (error.retryAfterSeconds ?? 0) * 1000);
            }
        },
    });

    if (session.status === 'suspended') {
        return <Navigate to="/suspended" replace />;
    }

    if (accepted !== null) {
        const destination = invitationDestination(session, accepted.member);
        if (destination !== null) {
            return <Navigate to={destination} replace />;
        }

        const limited = accept.error instanceof ApiError && accept.error.status === 429;
        return (
            <AuthLayout title="Joined your team — finish loading your session">
                {accept.isPending ? (
                    <p role="status">Loading your team and role…</p>
                ) : (
                    <>
                        <FormAlert
                            tone="warning"
                            title={limited ? 'Too many requests' : 'Team access is still loading'}
                        >
                            Retry to load your organization and role. You only need to accept once.
                        </FormAlert>
                        <RetrySession retryAt={retryAt} onRetry={() => accept.mutate()} />
                    </>
                )}
            </AuthLayout>
        );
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
