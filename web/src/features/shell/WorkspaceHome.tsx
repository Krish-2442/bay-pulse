import { CircleCheck, ShieldBan } from 'lucide-react';
import type { ReactNode } from 'react';

import { Badge } from '../../components/Badge';
import type { CurrentUser, Organization } from '../../lib/apiClient';
import { useSession } from '../auth/sessionStore';
import { ORGANIZATION_TYPE_LABELS, ROLE_LABELS, ROLE_NEXT_STEPS } from './labels';

interface DetailRow {
    label: string;
    value: ReactNode;
}

function DetailCard({ title, rows }: { title: string; rows: DetailRow[] }) {
    return (
        <section className="rounded-lg border border-border bg-surface">
            <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">{title}</h2>
            <dl className="divide-y divide-border">
                {rows.map((row) => (
                    <div key={row.label} className="grid grid-cols-3 gap-4 px-4 py-2.5">
                        <dt className="text-fg-muted">{row.label}</dt>
                        <dd className="col-span-2 min-w-0 break-words">{row.value}</dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}

function OrganizationStatusBadge({ status }: { status: Organization['status'] }) {
    if (status === 'SUSPENDED') {
        return (
            <Badge tone="danger" icon={<ShieldBan className="size-3.5" />}>
                Suspended
            </Badge>
        );
    }

    return (
        <Badge tone="success" icon={<CircleCheck className="size-3.5" />}>
            Active
        </Badge>
    );
}

function accountRowsFor(user: CurrentUser): DetailRow[] {
    const roleLabel = user.role === null ? 'None' : ROLE_LABELS[user.role];
    const emailStatus = (
        <Badge tone="success" icon={<CircleCheck className="size-3.5" />}>
            Verified
        </Badge>
    );

    return [
        { label: 'Name', value: user.displayName },
        { label: 'Email', value: user.email },
        { label: 'Role', value: roleLabel },
        { label: 'Email status', value: emailStatus },
    ];
}

function organizationRowsFor(organization: Organization | null): DetailRow[] {
    if (organization === null) {
        return [{ label: 'Scope', value: 'All organizations (platform admin)' }];
    }

    return [
        { label: 'Name', value: organization.name },
        { label: 'Type', value: ORGANIZATION_TYPE_LABELS[organization.type] },
        { label: 'Status', value: <OrganizationStatusBadge status={organization.status} /> },
        {
            label: 'Organization ID',
            value: <span className="font-mono text-meta">{organization.id}</span>,
        },
    ];
}

export function WorkspaceHome() {
    const { user } = useSession();

    if (user === null) {
        return null;
    }

    const nextStep = user.role === null ? null : ROLE_NEXT_STEPS[user.role];

    return (
        <div className="mx-auto flex max-w-5xl flex-col gap-6">
            <div>
                <h1 className="text-2xl font-semibold tracking-tight">
                    Welcome, {user.displayName}
                </h1>
                {nextStep !== null && <p className="mt-1 text-fg-muted">{nextStep}</p>}
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
                <DetailCard title="Your account" rows={accountRowsFor(user)} />
                <DetailCard title="Organization" rows={organizationRowsFor(user.organization)} />
            </div>
        </div>
    );
}
