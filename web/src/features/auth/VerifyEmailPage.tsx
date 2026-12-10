import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { FormAlert } from '../../components/FormAlert';
import { api, ApiError } from '../../lib/apiClient';
import { AuthLayout, LINK_CLASSES } from './AuthLayout';
import { useSession } from './sessionStore';

type VerifyState =
    | { status: 'verifying' }
    | { status: 'verified' }
    | { status: 'failed'; requestId: string | null };

// Tokens are single-use: StrictMode runs effects twice in dev, so both runs must share one POST
const verificationRequests = new Map<string, Promise<void>>();

function verifyOnce(token: string): Promise<void> {
    let pending = verificationRequests.get(token);

    if (pending === undefined) {
        pending = api.post('/api/v1/auth/verify-email', { body: { token }, anonymous: true });
        verificationRequests.set(token, pending);
    }

    return pending;
}

export function VerifyEmailPage() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token') ?? '';
    const session = useSession();
    const [state, setState] = useState<VerifyState>({ status: 'verifying' });

    useEffect(() => {
        if (token === '') {
            return undefined;
        }

        let isCurrent = true;

        verifyOnce(token).then(
            () => {
                if (isCurrent) {
                    setState({ status: 'verified' });
                }
            },
            (error: unknown) => {
                if (isCurrent) {
                    const requestId = error instanceof ApiError ? error.requestId : null;
                    setState({ status: 'failed', requestId });
                }
            },
        );

        return () => {
            isCurrent = false;
        };
    }, [token]);

    const continuePath = session.status === 'authenticated' ? '/' : '/login';
    const continueLabel = session.status === 'authenticated' ? 'Go to BayPulse' : 'Sign in';

    if (token === '' || state.status === 'failed') {
        const requestId = state.status === 'failed' ? state.requestId : null;

        return (
            <AuthLayout title="Link not valid">
                <FormAlert
                    tone="danger"
                    title="This verification link is invalid, already used or expired."
                    requestId={requestId}
                >
                    Register again with the same email to receive a fresh link.
                </FormAlert>
                <Link to="/register" className={`text-body ${LINK_CLASSES}`}>
                    Get a new link
                </Link>
            </AuthLayout>
        );
    }

    if (state.status === 'verifying') {
        return (
            <AuthLayout title="Verifying your email">
                <p className="flex items-center gap-2 text-body text-ink-2">
                    <LoaderCircle className="size-4 motion-safe:animate-spin" />
                    Confirming your link...
                </p>
            </AuthLayout>
        );
    }

    return (
        <AuthLayout title="Email verified">
            <FormAlert tone="success" title="Your email address is confirmed." />
            <Link to={continuePath} className={`text-body ${LINK_CLASSES}`}>
                {continueLabel}
            </Link>
        </AuthLayout>
    );
}
