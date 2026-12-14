import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { SubmitEvent } from 'react';
import { Link, useNavigate } from 'react-router';

import { Button } from '../../components/Button';
import { ApiErrorAlert } from '../../components/FormAlert';
import { TextField } from '../../components/TextField';
import { api, fieldError } from '../../lib/apiClient';
import { AuthLayout, FormDivider, LINK_CLASSES } from './AuthLayout';
import { OAuthButtons } from './OAuthButtons';

interface RegisterForm {
    displayName: string;
    email: string;
    password: string;
}

export function RegisterPage() {
    const navigate = useNavigate();
    const [displayName, setDisplayName] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');

    // The API answers 202 for every email, so this screen never reveals whether an account exists
    const register = useMutation({
        mutationFn: (form: RegisterForm) =>
            api.post('/api/v1/auth/register', { body: form, anonymous: true }),
        onSuccess: (accepted) => {
            const query = new URLSearchParams({ email: accepted.email });
            void navigate(`/check-email?${query.toString()}`);
        },
    });

    function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        register.mutate({ displayName: displayName.trim(), email: email.trim(), password });
    }

    const footer = (
        <>
            Already have an account?{' '}
            <Link to="/login" className={LINK_CLASSES}>
                Sign in
            </Link>
        </>
    );

    return (
        <AuthLayout
            title="Create your account"
            description="Operators and carriers both start here."
            footer={footer}
        >
            <OAuthButtons />
            <FormDivider label="or with email" />
            <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
                <ApiErrorAlert error={register.error} />
                <TextField
                    label="Full name"
                    autoComplete="name"
                    placeholder="Your full name"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    error={fieldError(register.error, 'displayName')}
                />
                <TextField
                    label="Work email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    error={fieldError(register.error, 'email')}
                />
                <TextField
                    label="Password"
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 12 characters"
                    hint="12 to 128 characters."
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    error={fieldError(register.error, 'password')}
                />
                <Button type="submit" isLoading={register.isPending}>
                    Create account
                </Button>
            </form>
        </AuthLayout>
    );
}
