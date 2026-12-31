import { useMutation } from '@tanstack/react-query';
import { LogOut, Truck, Warehouse } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode, SubmitEvent } from 'react';
import { Link } from 'react-router';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { TextField } from '../../components/TextField';
import { api, fieldError } from '../../lib/apiClient';
import type { Organization } from '../../lib/apiClient';
import { AuthLayout, LINK_CLASSES } from './AuthLayout';
import { clearPendingInvitation, readPendingInvitation } from './pendingInvitation';
import { reloadSession, signOut, useSession } from './sessionStore';

type OrganizationType = Organization['type'];

interface OrganizationTypeOption {
    value: OrganizationType;
    title: string;
    description: string;
    icon: ReactNode;
}

interface CreateOrganizationForm {
    type: OrganizationType;
    name: string;
}

const TYPE_OPTIONS: OrganizationTypeOption[] = [
    {
        value: 'OPERATOR',
        title: 'Warehouse operator',
        description: 'You run a facility with dock doors and receive scheduled trucks.',
        icon: <Warehouse className="size-5" strokeWidth={1.75} />,
    },
    {
        value: 'CARRIER',
        title: 'Carrier',
        description: 'You dispatch trucks and book dock appointments at facilities.',
        icon: <Truck className="size-5" strokeWidth={1.75} />,
    },
];

const OPTION_CLASSES =
    'flex cursor-pointer gap-3 rounded-lg border border-line bg-surface p-3 text-left ' +
    'has-checked:border-accent has-checked:bg-selected ' +
    'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus';

export function OnboardingPage() {
    const { user } = useSession();
    const [type, setType] = useState<OrganizationType>('OPERATOR');
    const [name, setName] = useState('');
    const [invitation, setInvitation] = useState(readPendingInvitation);

    useEffect(() => {
        const syncInvitation = () => setInvitation(readPendingInvitation());
        window.addEventListener('storage', syncInvitation);
        return () => window.removeEventListener('storage', syncInvitation);
    }, []);

    function dismissInvitation(): void {
        if (invitation !== null) {
            clearPendingInvitation(invitation);
            setInvitation(readPendingInvitation());
        }
    }

    // The new role only reaches the access token on rotation, so refresh before leaving onboarding
    const createOrganization = useMutation({
        mutationFn: async (form: CreateOrganizationForm) => {
            await api.post('/api/v1/organizations', { body: form });
            await reloadSession();
        },
    });

    const signOutMutation = useMutation({ mutationFn: signOut });

    function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault();
        createOrganization.mutate({ type, name: name.trim() });
    }

    const nameLabel = type === 'OPERATOR' ? 'Company name' : 'Carrier company name';

    return (
        <AuthLayout
            title="Set up your organization"
            description={`Signed in as ${user?.email ?? ''}`}
            footer={
                <Button
                    variant="ghost"
                    icon={<LogOut className="size-4" />}
                    isLoading={signOutMutation.isPending}
                    onClick={() => signOutMutation.mutate()}
                >
                    Sign out
                </Button>
            }
        >
            {invitation !== null && (
                <FormAlert tone="info" title="You have a pending invitation">
                    <div className="mt-1 flex items-center gap-3">
                        <Link
                            to={`/invitations/accept?token=${encodeURIComponent(invitation)}`}
                            className={LINK_CLASSES}
                        >
                            Join your team
                        </Link>
                        <Button variant="ghost" onClick={dismissInvitation}>
                            Dismiss
                        </Button>
                    </div>
                </FormAlert>
            )}
            <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
                <ApiErrorAlert error={createOrganization.error} />
                <fieldset className="flex flex-col gap-2">
                    <legend className="mb-2 text-body font-medium">
                        What does your company do?
                    </legend>
                    {TYPE_OPTIONS.map((option) => (
                        <label key={option.value} className={OPTION_CLASSES}>
                            <input
                                type="radio"
                                name="organizationType"
                                value={option.value}
                                checked={type === option.value}
                                onChange={() => setType(option.value)}
                                className="sr-only"
                            />
                            <span className="mt-0.5 text-accent-ink">{option.icon}</span>
                            <span className="flex flex-col gap-0.5">
                                <span className="text-body font-medium text-ink-1">
                                    {option.title}
                                </span>
                                <span className="text-meta text-ink-2">{option.description}</span>
                            </span>
                        </label>
                    ))}
                </fieldset>
                <TextField
                    label={nameLabel}
                    autoComplete="organization"
                    placeholder="Enter company name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    error={fieldError(createOrganization.error, 'name')}
                />
                <Button type="submit" isLoading={createOrganization.isPending}>
                    Create organization
                </Button>
            </form>
            {invitation === null && (
                <FormAlert tone="info" title="Joining an existing team?">
                    Ask an admin to invite this email address. The invitation link adds you
                    directly.
                </FormAlert>
            )}
        </AuthLayout>
    );
}
