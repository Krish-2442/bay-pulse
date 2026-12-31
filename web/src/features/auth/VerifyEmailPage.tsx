import { useMutation } from '@tanstack/react-query';
import { useState, type SubmitEvent } from 'react';
import { Link, useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { FormAlert } from '../../components/FormAlert';
import { TextField } from '../../components/TextField';
import { api, ApiError } from '../../lib/apiClient';
import { AuthLayout, LINK_CLASSES } from './AuthLayout';
import { useSession } from './sessionStore';

function InvalidLink({ requestId }: { requestId: string | null }) {
    return (
        <AuthLayout title="Link not valid">
            <FormAlert
                tone="danger"
                title="This verification link is invalid, already used or expired."
                requestId={requestId}
            >
                Use the latest email or register again with the same address.
            </FormAlert>
            <Link to="/register" className={`text-body ${LINK_CLASSES}`}>
                Get a new link
            </Link>
        </AuthLayout>
    );
}

function ConfirmPassword({ token }: { token: string }) {
    const { status } = useSession();
    const [password, setPassword] = useState('');
    const verification = useMutation({
        mutationFn: () =>
            api.post('/api/v1/auth/verify-email', { body: { token, password }, anonymous: true }),
    });

    function submit(event: SubmitEvent<HTMLFormElement>): void {
        event.preventDefault();
        if (!verification.isPending) {
            verification.mutate();
        }
    }

    if (verification.isSuccess) {
        const signedIn = status === 'authenticated';
        return (
            <AuthLayout title="Email verified">
                <FormAlert tone="success" title="Your email address is confirmed." />
                <Link to={signedIn ? '/' : '/login'} className={`text-body ${LINK_CLASSES}`}>
                    {signedIn ? 'Go to BayPulse' : 'Sign in'}
                </Link>
            </AuthLayout>
        );
    }

    const error = verification.error instanceof ApiError ? verification.error : null;
    if (error?.status === 400 && !error.issueFor('password')) {
        return <InvalidLink requestId={error.requestId} />;
    }

    const passwordError =
        error?.status === 401
            ? 'Incorrect password. Enter the password you used to register.'
            : error?.issueFor('password');
    const canRetry = verification.isError && !passwordError;

    return (
        <AuthLayout
            title="Verify your email"
            description="Enter the password you chose when you registered."
        >
            <form onSubmit={submit} className="flex flex-col gap-4">
                {canRetry && (
                    <FormAlert
                        tone="warning"
                        title={
                            error?.status === 429 ? 'Too many requests' : 'Verification interrupted'
                        }
                        requestId={error?.requestId}
                    >
                        {error?.message ?? 'Please try again in a moment.'}
                    </FormAlert>
                )}
                <TextField
                    label="Password"
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={128}
                    disabled={verification.isPending}
                    value={password}
                    onChange={(event) => {
                        setPassword(event.target.value);
                        if (passwordError) {
                            verification.reset();
                        }
                    }}
                    error={passwordError}
                />
                <Button type="submit" isLoading={verification.isPending}>
                    {canRetry ? 'Try again' : 'Verify email'}
                </Button>
            </form>
        </AuthLayout>
    );
}

export function VerifyEmailPage() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token')?.trim();

    if (!token) {
        return <InvalidLink requestId={null} />;
    }

    return <ConfirmPassword key={token} token={token} />;
}
