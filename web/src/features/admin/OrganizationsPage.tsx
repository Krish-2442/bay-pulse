import { useMutation } from '@tanstack/react-query';
import { Building, CircleCheck, ExternalLink, OctagonPause, Truck, Warehouse } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import type { DataTableColumn } from '../../components/DataTable';
import { DataTable } from '../../components/DataTable';
import { ApiErrorAlert } from '../../components/FormAlert';
import { SelectField } from '../../components/SelectField';
import { TextField } from '../../components/TextField';
import { api } from '../../lib/apiClient';
import { formatIstDateTime } from '../money/moneyFormat';
import { ORGANIZATION_TYPE_LABELS } from '../shell/labels';
import { useOrganizationPages } from './adminQueries';
import type { AdminOrganization, OrganizationStatus, OrganizationType } from './adminQueries';
import { OrganizationStatusDialog } from './OrganizationStatusDialog';

const SEARCH_DEBOUNCE_MS = 300;
// The API rejects shorter searches with 400, so one letter keeps the list unfiltered
const MIN_SEARCH_LENGTH = 2;
// Served by the API (proxied by Vite in dev, Cloudflare Pages in production), not by the SPA router
const QUEUE_DASHBOARD_PATH = '/admin/queues';

function StatusBadge({ status }: { status: OrganizationStatus }) {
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

function TypeBadge({ type }: { type: OrganizationType }) {
    const Icon = type === 'OPERATOR' ? Warehouse : Truck;

    return (
        <Badge tone="neutral" icon={<Icon className="size-3.5" />}>
            {ORGANIZATION_TYPE_LABELS[type]}
        </Badge>
    );
}

function useQueueDashboardLauncher() {
    const mutation = useMutation({
        mutationFn: () => api.post('/api/v1/admin/queue-session'),
    });

    function open(): void {
        // Opened inside the click so popup blockers allow it, then pointed at the dashboard once
        // the 15 minute session cookie is set
        const tab = window.open('', '_blank');

        mutation.mutate(undefined, {
            onSuccess: () => {
                if (tab === null) {
                    window.location.assign(QUEUE_DASHBOARD_PATH);
                    return;
                }

                tab.opener = null;
                tab.location.href = QUEUE_DASHBOARD_PATH;
            },
            onError: () => tab?.close(),
        });
    }

    return { open, isPending: mutation.isPending, error: mutation.error };
}

export function OrganizationsPage() {
    const [type, setType] = useState<OrganizationType | null>(null);
    const [status, setStatus] = useState<OrganizationStatus | null>(null);
    const [searchText, setSearchText] = useState('');
    const [query, setQuery] = useState('');
    const [changing, setChanging] = useState<AdminOrganization | null>(null);
    const pages = useOrganizationPages({ type, status, q: query });
    const queues = useQueueDashboardLauncher();
    const rows = pages.data?.pages.flatMap((page) => page.items);

    useEffect(() => {
        const trimmed = searchText.trim();
        const nextQuery = trimmed.length >= MIN_SEARCH_LENGTH ? trimmed : '';
        const timer = window.setTimeout(() => setQuery(nextQuery), SEARCH_DEBOUNCE_MS);

        return () => window.clearTimeout(timer);
    }, [searchText]);

    const columns: DataTableColumn<AdminOrganization>[] = [
        {
            key: 'name',
            header: 'Organization',
            render: (organization) => (
                <span className="font-medium text-ink-1">{organization.name}</span>
            ),
        },
        {
            key: 'type',
            header: 'Type',
            render: (organization) => <TypeBadge type={organization.type} />,
        },
        {
            key: 'status',
            header: 'Status',
            render: (organization) => <StatusBadge status={organization.status} />,
        },
        {
            key: 'created',
            header: 'Created (IST)',
            cellClassName: 'tabular-nums whitespace-nowrap',
            render: (organization) => formatIstDateTime(organization.createdAt),
        },
        {
            key: 'actions',
            header: 'Actions',
            align: 'right',
            render: (organization) => (
                <Button
                    variant="secondary"
                    className="h-8"
                    aria-label={`${organization.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'} ${organization.name}`}
                    onClick={() => setChanging(organization)}
                >
                    {organization.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                </Button>
            ),
        },
    ];

    const footer =
        rows === undefined ? undefined : (
            <>
                <span className="tabular-nums">
                    {rows.length} {rows.length === 1 ? 'organization' : 'organizations'} shown
                </span>
                {pages.hasNextPage && (
                    <Button
                        variant="secondary"
                        isLoading={pages.isFetchingNextPage}
                        onClick={() => void pages.fetchNextPage()}
                    >
                        Load more
                    </Button>
                )}
            </>
        );

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-page font-semibold">Organizations</h1>
                    <p className="mt-1 text-body text-ink-2">
                        Every operator and carrier on BayPulse; suspend or restore access
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button
                        variant="secondary"
                        icon={<ExternalLink className="size-4" aria-hidden="true" />}
                        isLoading={queues.isPending}
                        onClick={queues.open}
                    >
                        Open queue dashboard
                    </Button>
                </div>
            </div>

            <ApiErrorAlert error={queues.error} />

            <div className="flex flex-wrap items-end gap-3">
                <SelectField
                    label="Type"
                    value={type ?? ''}
                    onChange={(event) =>
                        setType(
                            event.target.value === ''
                                ? null
                                : (event.target.value as OrganizationType),
                        )
                    }
                >
                    <option value="">All types</option>
                    <option value="OPERATOR">Operators</option>
                    <option value="CARRIER">Carriers</option>
                </SelectField>
                <SelectField
                    label="Status"
                    value={status ?? ''}
                    onChange={(event) =>
                        setStatus(
                            event.target.value === ''
                                ? null
                                : (event.target.value as OrganizationStatus),
                        )
                    }
                >
                    <option value="">All statuses</option>
                    <option value="ACTIVE">Active</option>
                    <option value="SUSPENDED">Suspended</option>
                </SelectField>
                <TextField
                    label="Search by name"
                    type="search"
                    className="min-w-56 flex-1 sm:max-w-xs"
                    value={searchText}
                    onChange={(event) => setSearchText(event.target.value)}
                />
            </div>

            <DataTable
                label="Organizations"
                columns={columns}
                rows={rows}
                rowKey={(organization) => organization.id}
                isLoading={pages.isPending}
                error={pages.error}
                onRetry={() => void pages.refetch()}
                empty={{
                    icon: Building,
                    title: 'No organizations match',
                    message: 'Clear the filters or try another name.',
                }}
                footer={footer}
            />

            {changing !== null && (
                <OrganizationStatusDialog
                    organization={changing}
                    onClose={() => setChanging(null)}
                />
            )}
        </div>
    );
}
