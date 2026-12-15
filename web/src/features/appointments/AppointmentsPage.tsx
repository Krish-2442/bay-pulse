import { ClipboardList, Clock, Plus } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import type { DataTableColumn } from '../../components/DataTable';
import { DoorTypeChip } from '../../components/DoorTypeChip';
import { FormAlert } from '../../components/FormAlert';
import { SelectField } from '../../components/SelectField';
import { StatusBadge, statusAppearance } from '../../components/StatusBadge';
import { TextField } from '../../components/TextField';
import { canRunYardActions } from '../auth/RouteGuards';
import { useSession } from '../auth/sessionStore';
import { useFacilities } from '../settings/facilityQueries';
import type { Facility } from '../settings/facilityQueries';
import { formatLocalDay, formatLocalTime, zoneLabel } from '../yard-board/facilityTime';
import { useNow } from '../yard-board/useNow';
import { AppointmentDrawer } from './AppointmentDrawer';
import { useAppointmentPages } from './appointmentQueries';
import type { AppointmentFilters } from './appointmentQueries';
import { APPOINTMENT_STATUSES } from './appointmentRules';
import type { Appointment, AppointmentStatus } from './appointmentRules';
import { WalkInDialog } from './WalkInDialog';

type FilterParam = 'facility' | 'status' | 'from' | 'to' | 'appointment';

interface FilterBarProps {
    facilities: Facility[];
    facilityId: string | null;
    filters: AppointmentFilters;
    onChange: (name: FilterParam, value: string | null) => void;
    onClear: () => void;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
// The zone abbreviation only changes on DST boundaries, so a slow tick is enough
const ZONE_TICK_MS = 60_000;

function readDate(value: string | null): string | null {
    return value !== null && DATE_PATTERN.test(value) ? value : null;
}

function readStatus(value: string | null): AppointmentStatus | null {
    return APPOINTMENT_STATUSES.find((status) => status === value) ?? null;
}

function buildColumns(onOpen: (id: string) => void): DataTableColumn<Appointment>[] {
    return [
        {
            key: 'when',
            header: 'When (facility time)',
            cellClassName: 'tabular-nums whitespace-nowrap',
            render: (row) =>
                `${formatLocalDay(row.startsAt, row.timezone)} · ${formatLocalTime(row.startsAt, row.timezone)}–${formatLocalTime(row.endsAt, row.timezone)}`,
        },
        {
            key: 'load',
            header: 'Load reference',
            render: (row) => (
                <button
                    type="button"
                    title="Open details"
                    onClick={() => onOpen(row.id)}
                    className="font-mono text-accent-ink hover:underline"
                >
                    {row.loadReference}
                </button>
            ),
        },
        { key: 'carrier', header: 'Carrier', render: (row) => row.carrierName },
        {
            key: 'door',
            header: 'Door',
            render: (row) => (
                <span className="inline-flex items-center gap-2">
                    <span className="font-mono">{row.doorCode}</span>
                    <DoorTypeChip doorType={row.doorType} />
                </span>
            ),
        },
        {
            key: 'pallets',
            header: 'Pallets',
            align: 'right',
            cellClassName: 'tabular-nums',
            render: (row) => row.palletCount,
        },
        {
            key: 'status',
            header: 'Status',
            // List rows carry no check-in time, so Delayed appears only on the Live Yard Board
            render: (row) => (
                <span className="inline-flex items-center gap-2">
                    <StatusBadge status={row.status} />
                    {row.isWalkIn && <Badge tone="info">Walk-in</Badge>}
                </span>
            ),
        },
    ];
}

function FilterBar({ facilities, facilityId, filters, onChange, onClear }: FilterBarProps) {
    const hasFilters = filters.status !== null || filters.from !== null || filters.to !== null;

    return (
        <div className="flex flex-wrap items-end gap-3">
            {facilities.length > 1 && (
                <SelectField
                    label="Facility"
                    value={facilityId ?? ''}
                    onChange={(event) => onChange('facility', event.target.value)}
                >
                    {facilities.map((facility) => (
                        <option key={facility.id} value={facility.id}>
                            {facility.name}
                        </option>
                    ))}
                </SelectField>
            )}
            <SelectField
                label="Status"
                value={filters.status ?? ''}
                onChange={(event) => onChange('status', event.target.value)}
            >
                <option value="">All statuses</option>
                {APPOINTMENT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                        {statusAppearance(status).label}
                    </option>
                ))}
            </SelectField>
            <TextField
                label="From"
                type="date"
                value={filters.from ?? ''}
                onChange={(event) => onChange('from', event.target.value)}
                inputClassName="tabular-nums"
            />
            <TextField
                label="To"
                type="date"
                value={filters.to ?? ''}
                onChange={(event) => onChange('to', event.target.value)}
                inputClassName="tabular-nums"
            />
            {hasFilters && (
                <Button variant="ghost" onClick={onClear}>
                    Clear filters
                </Button>
            )}
        </div>
    );
}

export function AppointmentsPage() {
    const { user } = useSession();
    const [searchParams, setSearchParams] = useSearchParams();
    const [isWalkInOpen, setIsWalkInOpen] = useState(false);
    const nowMs = useNow(ZONE_TICK_MS);
    const facilitiesQuery = useFacilities();

    const facilities = facilitiesQuery.data?.items ?? [];
    // A ?facility= link wins; platform admins have no facility list and see every facility
    const facilityId = searchParams.get('facility') ?? facilities[0]?.id ?? null;
    const facility = facilities.find((item) => item.id === facilityId) ?? null;
    const filters: AppointmentFilters = {
        facilityId,
        status: readStatus(searchParams.get('status')),
        from: readDate(searchParams.get('from')),
        to: readDate(searchParams.get('to')),
    };
    const hasRangeError = filters.from !== null && filters.to !== null && filters.from > filters.to;

    // Wait for the facility list, so the first request already carries the facility filter
    const pages = useAppointmentPages(filters, !facilitiesQuery.isPending && !hasRangeError);
    const rows = pages.data?.pages.flatMap((page) => page.items);
    const openAppointmentId = searchParams.get('appointment');
    const canWalkIn = user !== null && canRunYardActions(user) && facilities.length > 0;

    function updateParam(name: FilterParam, value: string | null): void {
        setSearchParams((current) => {
            const next = new URLSearchParams(current);

            if (value === null || value === '') {
                next.delete(name);
            } else {
                next.set(name, value);
            }

            return next;
        });
    }

    // One update for all three: separate setSearchParams calls in one click would overwrite each other
    function clearFilters(): void {
        setSearchParams((current) => {
            const next = new URLSearchParams(current);
            next.delete('status');
            next.delete('from');
            next.delete('to');
            return next;
        });
    }

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-page font-semibold">Appointments</h1>
                    <p className="mt-1 text-body text-ink-2">
                        {facility?.name ?? 'All facilities'} · newest bookings first
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {facility !== null && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-sunken px-2.5 py-1 text-meta text-ink-2">
                            <Clock className="size-3.5" aria-hidden="true" />
                            {zoneLabel(facility.timezone, nowMs)}
                        </span>
                    )}
                    {canWalkIn && (
                        <Button
                            icon={<Plus className="size-4" aria-hidden="true" />}
                            onClick={() => setIsWalkInOpen(true)}
                        >
                            Walk-in
                        </Button>
                    )}
                </div>
            </div>

            <FilterBar
                facilities={facilities}
                facilityId={facilityId}
                filters={filters}
                onChange={updateParam}
                onClear={clearFilters}
            />

            {hasRangeError && (
                <FormAlert tone="warning" title="The From date is after the To date.">
                    Pick a From date on or before the To date to see results.
                </FormAlert>
            )}

            <DataTable
                label="Appointments"
                columns={buildColumns((id) => updateParam('appointment', id))}
                rows={hasRangeError ? [] : rows}
                rowKey={(row) => row.id}
                isLoading={pages.isPending}
                error={pages.error}
                onRetry={() => void pages.refetch()}
                selectedKey={openAppointmentId}
                empty={{
                    icon: ClipboardList,
                    title: 'No appointments match',
                    message: 'Change the status or dates, or check in a walk-in.',
                }}
                footer={
                    rows === undefined || rows.length === 0 ? undefined : (
                        <>
                            <span className="tabular-nums">Showing {rows.length} appointments</span>
                            <Button
                                variant="secondary"
                                disabled={!pages.hasNextPage}
                                isLoading={pages.isFetchingNextPage}
                                onClick={() => void pages.fetchNextPage()}
                            >
                                {pages.hasNextPage ? 'Load more' : 'All loaded'}
                            </Button>
                        </>
                    )
                }
            />

            {openAppointmentId !== null && (
                <AppointmentDrawer
                    key={openAppointmentId}
                    appointmentId={openAppointmentId}
                    onClose={() => updateParam('appointment', null)}
                />
            )}

            {isWalkInOpen && (
                <WalkInDialog
                    facilities={facilities}
                    defaultFacilityId={facilityId}
                    onClose={() => setIsWalkInOpen(false)}
                    onCreated={(appointment) => {
                        setIsWalkInOpen(false);
                        updateParam('appointment', appointment.id);
                    }}
                />
            )}
        </div>
    );
}
