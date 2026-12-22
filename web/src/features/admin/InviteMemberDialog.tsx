import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { SelectField } from '../../components/SelectField';
import { TextField } from '../../components/TextField';
import { api, ApiError, fieldError } from '../../lib/apiClient';
import type { Organization } from '../../lib/apiClient';
import { formatIstDateTime } from '../money/moneyFormat';
import { ROLE_LABELS } from '../shell/labels';
import type { InvitableRole, Invitation } from './adminQueries';

interface InviteMemberDialogProps {
    organizationType: Organization['type'];
    onClose: () => void;
}

// The API rejects a role that does not match the organization type
const ROLES_BY_TYPE: Record<Organization['type'], InvitableRole[]> = {
    OPERATOR: ['GATE_CLERK', 'OPERATOR_ADMIN'],
    CARRIER: ['CARRIER_DISPATCHER'],
};

function hasFieldIssue(error: unknown): boolean {
    return error instanceof ApiError && error.issues.length > 0;
}

export function InviteMemberDialog({ organizationType, onClose }: InviteMemberDialogProps) {
    const roles = ROLES_BY_TYPE[organizationType];
    const [email, setEmail] = useState('');
    const [role, setRole] = useState<InvitableRole>(roles[0] ?? 'CARRIER_DISPATCHER');
    const [sent, setSent] = useState<Invitation | null>(null);

    const mutation = useMutation({
        mutationFn: () => api.post('/api/v1/invitations', { body: { email: email.trim(), role } }),
        onSuccess: (invitation) => setSent(invitation),
    });

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        mutation.mutate();
    }

    function inviteAnother(): void {
        setSent(null);
        setEmail('');
        mutation.reset();
    }

    if (sent !== null) {
        return (
            <Modal
                title="Invitation sent"
                size="form"
                onClose={onClose}
                footer={
                    <>
                        <Button variant="secondary" onClick={inviteAnother}>
                            Invite another
                        </Button>
                        <Button onClick={onClose}>Done</Button>
                    </>
                }
            >
                <FormAlert tone="success" title={`Invitation sent to ${sent.email}`}>
                    They join as {ROLE_LABELS[sent.role].toLowerCase()} once they accept. The link
                    expires on {formatIstDateTime(sent.expiresAt)} IST.
                </FormAlert>
            </Modal>
        );
    }

    return (
        <Modal
            title="Invite a teammate"
            size="form"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button type="submit" form="invite-member-form" isLoading={mutation.isPending}>
                        Send invitation
                    </Button>
                </>
            }
        >
            <form
                id="invite-member-form"
                noValidate
                onSubmit={handleSubmit}
                className="flex flex-col gap-4"
            >
                <TextField
                    label="Email"
                    type="email"
                    autoComplete="off"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    error={fieldError(mutation.error, 'email')}
                />
                {roles.length > 1 ? (
                    <SelectField
                        label="Role"
                        value={role}
                        onChange={(event) => setRole(event.target.value as InvitableRole)}
                        error={fieldError(mutation.error, 'role')}
                    >
                        {roles.map((option) => (
                            <option key={option} value={option}>
                                {ROLE_LABELS[option]}
                            </option>
                        ))}
                    </SelectField>
                ) : (
                    <p className="text-body text-ink-2">
                        They join as a {ROLE_LABELS[role].toLowerCase()}.
                    </p>
                )}
                <p className="text-meta text-ink-3">
                    BayPulse emails a single-use link. Pending invitations are not listed here; send
                    a new one if the link expires.
                </p>
                {!hasFieldIssue(mutation.error) && <ApiErrorAlert error={mutation.error} />}
            </form>
        </Modal>
    );
}
