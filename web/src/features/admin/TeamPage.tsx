import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Clock, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';

import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import type { DataTableColumn } from '../../components/DataTable';
import { DataTable } from '../../components/DataTable';
import { ApiErrorAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { api } from '../../lib/apiClient';
import { useSession } from '../auth/sessionStore';
import { formatIstDateTime } from '../money/moneyFormat';
import { ROLE_LABELS } from '../shell/labels';
import { adminKeys, useTeam } from './adminQueries';
import type { TeamMember } from './adminQueries';
import { InviteMemberDialog } from './InviteMemberDialog';

interface RemoveMemberDialogProps {
    member: TeamMember;
    onClose: () => void;
}

function RemoveMemberDialog({ member, onClose }: RemoveMemberDialogProps) {
    const queryClient = useQueryClient();

    const mutation = useMutation({
        mutationFn: () =>
            api.delete('/api/v1/team/{userId}', { pathParams: { userId: member.id } }),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: adminKeys.team });
            onClose();
        },
    });

    return (
        <Modal
            title="Remove member"
            size="confirm"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button
                        variant="danger"
                        isLoading={mutation.isPending}
                        onClick={() => mutation.mutate()}
                    >
                        Remove member
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-3">
                <p className="text-body text-ink-2">
                    {member.displayName} ({member.email}) loses access right away and is signed out
                    on every device. Their past bookings and actions stay in the history.
                </p>
                <ApiErrorAlert error={mutation.error} />
            </div>
        </Modal>
    );
}

export function TeamPage() {
    const { user } = useSession();
    const team = useTeam();
    const [isInviteOpen, setIsInviteOpen] = useState(false);
    const [removing, setRemoving] = useState<TeamMember | null>(null);
    const organization = user?.organization ?? null;

    const columns: DataTableColumn<TeamMember>[] = [
        {
            key: 'name',
            header: 'Member',
            render: (member) => (
                <span className="flex items-center gap-2">
                    <span className="truncate font-medium text-ink-1">{member.displayName}</span>
                    {member.id === user?.id && <Badge tone="neutral">You</Badge>}
                </span>
            ),
        },
        {
            key: 'email',
            header: 'Email',
            cellClassName: 'font-mono text-meta',
            render: (member) => member.email,
        },
        {
            key: 'role',
            header: 'Role',
            render: (member) => <Badge tone="info">{ROLE_LABELS[member.role]}</Badge>,
        },
        {
            key: 'verified',
            header: 'Email status',
            render: (member) =>
                member.emailVerified ? (
                    <Badge tone="success" icon={<CircleCheck className="size-3.5" />}>
                        Verified
                    </Badge>
                ) : (
                    <Badge tone="warning" icon={<Clock className="size-3.5" />}>
                        Not verified
                    </Badge>
                ),
        },
        {
            key: 'joined',
            header: 'Joined (IST)',
            cellClassName: 'tabular-nums whitespace-nowrap',
            render: (member) => formatIstDateTime(member.createdAt),
        },
        {
            key: 'actions',
            header: 'Actions',
            align: 'right',
            // Removing yourself is refused by the API, so the button is not offered
            render: (member) =>
                member.id === user?.id ? null : (
                    <Button
                        variant="ghost"
                        className="h-8"
                        aria-label={`Remove ${member.displayName}`}
                        onClick={() => setRemoving(member)}
                    >
                        Remove
                    </Button>
                ),
        },
    ];

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-page font-semibold">Team</h1>
                    <p className="mt-1 text-body text-ink-2">
                        Everyone who can sign in to {organization?.name ?? 'your organization'}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button
                        icon={<UserPlus className="size-4" aria-hidden="true" />}
                        disabled={organization === null}
                        onClick={() => setIsInviteOpen(true)}
                    >
                        Invite teammate
                    </Button>
                </div>
            </div>

            <DataTable
                label="Team members"
                columns={columns}
                rows={team.data?.members}
                rowKey={(member) => member.id}
                isLoading={team.isPending}
                error={team.error}
                onRetry={() => void team.refetch()}
                empty={{
                    icon: Users,
                    title: 'No members yet',
                    message: 'Invite a teammate to share the work.',
                }}
            />

            {isInviteOpen && organization !== null && (
                <InviteMemberDialog
                    organizationType={organization.type}
                    onClose={() => setIsInviteOpen(false)}
                />
            )}

            {removing !== null && (
                <RemoveMemberDialog member={removing} onClose={() => setRemoving(null)} />
            )}
        </div>
    );
}
