import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { SubmitEvent } from 'react';
import { Link, useNavigate } from 'react-router';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { TextField } from '../../components/TextField';
import { api, ApiError, fieldError, getSessionVersion } from '../../lib/apiClient';
import { AuthLayout, FormDivider, LINK_CLASSES } from './AuthLayout';
import { OAuthButtons } from './OAuthButtons';
import { signIn, useSession } from './sessionStore';

interface LoginForm {
    email: string;
    password: string;
}

function isUnverifiedEmailError(error: unknown): boolean {
    return error instanceof ApiError && error.reason === 'EMAIL_NOT_VERIFIED';
}

export async function loginWithPassword(form: LoginForm): Promise<void> {
    const version = getSessionVersion();
    const session = await api.post('/api/v1/auth/login', { body: form, anonymous: true });
    signIn(session, version);
}

export function LoginPage() {
    const navigate = useNavigate();
    const { notice } = useSession();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');

    // On success GuestOnlyRoute sees the new session and redirects (honoring ?next=)
    const login = useMutation({
        mutationFn: loginWithPassword,
        onError: (error, form) => {
            if (isUnverifiedEmailError(error)) {
                const query = new URLSearchParams({ email: form.email, reason: 'unverified' });
                void navigate(`/check-email?${query.toString()}`);
            }
        },
    });

    function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        login.mutate({ email: email.trim(), password });
    }

    const footer = (
        <>
            New to BayPulse?{' '}
            <Link to="/register" className={LINK_CLASSES}>
                Create an account
            </Link>
        </>
    );

    return (
        <AuthLayout
            title="Sign in"
            description="Dock scheduling and yard operations."
            footer={footer}
        >
            {notice !== null && <FormAlert tone="info" title={notice} />}
            <OAuthButtons />
            <FormDivider label="or with email" />
            <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
                {!isUnverifiedEmailError(login.error) && <ApiErrorAlert error={login.error} />}
                <TextField
                    label="Email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    error={fieldError(login.error, 'email')}
                />
                <TextField
                    label="Password"
                    type="password"
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    error={fieldError(login.error, 'password')}
                />
                <Button type="submit" isLoading={login.isPending}>
                    Sign in
                </Button>
            </form>
        </AuthLayout>
    );
}
