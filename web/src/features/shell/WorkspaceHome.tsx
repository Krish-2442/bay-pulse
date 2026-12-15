import { CalendarPlus, CircleCheck, ClipboardList, OctagonPause } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { Badge } from '../../components/Badge';
import type { CurrentUser, Organization } from '../../lib/apiClient';
import { isCarrierDispatcher } from '../auth/RouteGuards';
import { useSession } from '../auth/sessionStore';
import { ORGANIZATION_TYPE_LABELS, ROLE_LABELS, ROLE_NEXT_STEPS } from './labels';

interface DetailRow {
    label: string;
    value: ReactNode;
}

function DetailCard({ title, rows }: { title: string; rows: DetailRow[] }) {
    return (
        <section className="rounded-lg border border-line bg-surface shadow-sm">
            <h2 className="border-b border-line px-4 py-3 text-title font-semibold">{title}</h2>
            <dl className="divide-y divide-line">
                {rows.map((row) => (
                    <div key={row.label} className="grid grid-cols-3 gap-4 px-4 py-3">
                        <dt className="text-ink-3">{row.label}</dt>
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
            <Badge tone="danger" icon={<OctagonPause className="size-3.5" />}>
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

function CarrierQuickLinks() {
    return (
        <div className="flex flex-wrap gap-2">
            <Link
                to="/carrier/book"
                className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-3.5 text-body font-semibold text-on-accent shadow-xs hover:bg-accent-hover"
            >
                <CalendarPlus className="size-4" aria-hidden="true" />
                Book a slot
            </Link>
            <Link
                to="/carrier/appointments"
                className="inline-flex h-9 items-center gap-2 rounded-md border border-line-input bg-surface px-3.5 text-body font-medium text-ink-1 hover:border-line-input-hover hover:bg-hover"
            >
                <ClipboardList className="size-4" aria-hidden="true" />
                My appointments
            </Link>
        </div>
    );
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
                <h1 className="text-page font-semibold">Welcome, {user.displayName}</h1>
                {nextStep !== null && <p className="mt-1 text-ink-2">{nextStep}</p>}
            </div>
            {isCarrierDispatcher(user) && <CarrierQuickLinks />}
            <div className="grid items-start gap-4 lg:grid-cols-2">
                <DetailCard title="Your account" rows={accountRowsFor(user)} />
                <DetailCard title="Organization" rows={organizationRowsFor(user.organization)} />
            </div>
        </div>
    );
}
