import { useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, ClipboardList } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { DataTable } from '../../components/DataTable';
import type { DataTableColumn } from '../../components/DataTable';
import { DoorTypeChip } from '../../components/DoorTypeChip';
import { FormAlert } from '../../components/FormAlert';
import { SelectField } from '../../components/SelectField';
import { StatusBadge, statusAppearance } from '../../components/StatusBadge';
import { TextField } from '../../components/TextField';
import { useEventStream } from '../../lib/useEventStream';
import type { LiveEvent, StreamTarget } from '../../lib/useEventStream';
import { appointmentKeys, useAppointmentPages } from '../appointments/appointmentQueries';
import type { AppointmentFilters } from '../appointments/appointmentQueries';
import { APPOINTMENT_STATUSES } from '../appointments/appointmentRules';
import type { Appointment, AppointmentStatus } from '../appointments/appointmentRules';
import { formatLocalDay, formatLocalTime } from '../yard-board/facilityTime';
import { LiveIndicator } from '../yard-board/LiveIndicator';
import { readLocalDate } from './bookingRules';
import { CarrierAppointmentDrawer } from './CarrierAppointmentDrawer';

type FilterParam = 'status' | 'from' | 'to' | 'appointment';

// The org channel carries every change to this carrier's own bookings, at any facility
const ORG_STREAM: StreamTarget = { channel: 'org' };

function readStatus(value: string | null): AppointmentStatus | null {
    return APPOINTMENT_STATUSES.find((status) => status === value) ?? null;
}

function announcementFor(event: Exclude<LiveEvent, { type: 'availability.changed' }>): string {
    const { appointment } = event;
    const subject = `Load ${appointment.loadReference} at ${appointment.facilityName}`;

    switch (event.type) {
        case 'appointment.rescheduled':
            return `${subject}: rescheduled`;
        case 'appointment.door_changed':
            return `${subject}: moved to door ${appointment.doorCode}`;
        case 'appointment.pallets_updated':
            return `${subject}: pallet count updated to ${appointment.palletCount}`;
        case 'detention.started':
            return `${subject}: detention started`;
        default:
            return `${subject}: ${statusAppearance(appointment.status).label}`;
    }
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
        { key: 'facility', header: 'Facility', render: (row) => row.facilityName },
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
        { key: 'status', header: 'Status', render: (row) => <StatusBadge status={row.status} /> },
    ];
}

export function CarrierAppointmentsPage() {
    const queryClient = useQueryClient();
    const [searchParams, setSearchParams] = useSearchParams();
    const [announcement, setAnnouncement] = useState('');

    // facilityId stays null: the API already limits a carrier to its own company's bookings
    const filters: AppointmentFilters = {
        facilityId: null,
        status: readStatus(searchParams.get('status')),
        from: readLocalDate(searchParams.get('from')),
        to: readLocalDate(searchParams.get('to')),
    };
    const hasRangeError = filters.from !== null && filters.to !== null && filters.from > filters.to;
    const hasFilters = filters.status !== null || filters.from !== null || filters.to !== null;
    const pages = useAppointmentPages(filters, !hasRangeError);
    const rows = pages.data?.pages.flatMap((page) => page.items);
    const openAppointmentId = searchParams.get('appointment');

    const stream = useEventStream({
        target: ORG_STREAM,
        onEvent: (event) => {
            if (event.type === 'availability.changed') {
                return;
            }

            const { appointment } = event;
            // The event carries the full current row, so the open drawer updates without a request
            queryClient.setQueryData(appointmentKeys.detail(appointment.id), appointment);
            void queryClient.invalidateQueries({
                queryKey: appointmentKeys.events(appointment.id),
            });
            void queryClient.invalidateQueries({ queryKey: ['appointments', 'list'] });
            setAnnouncement(announcementFor(event));
        },
        // Events sent while disconnected are lost: reload the list, the drawer and its history
        onResync: () => {
            void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
        },
    });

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
                    <h1 className="text-page font-semibold">My appointments</h1>
                    <p className="mt-1 text-body text-ink-2">
                        Your company's bookings at every facility · newest first
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <LiveIndicator
                        status={stream.status}
                        lastUpdatedAt={pages.dataUpdatedAt === 0 ? null : pages.dataUpdatedAt}
                    />
                    <Link
                        to="/carrier/book"
                        className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-3.5 text-body font-semibold text-on-accent shadow-xs hover:bg-accent-hover"
                    >
                        <CalendarPlus className="size-4" aria-hidden="true" />
                        Book a slot
                    </Link>
                </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
                <SelectField
                    label="Status"
                    value={filters.status ?? ''}
                    onChange={(event) => updateParam('status', event.target.value)}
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
                    onChange={(event) => updateParam('from', event.target.value)}
                    inputClassName="tabular-nums"
                />
                <TextField
                    label="To"
                    type="date"
                    value={filters.to ?? ''}
                    onChange={(event) => updateParam('to', event.target.value)}
                    inputClassName="tabular-nums"
                />
                {hasFilters && (
                    <Button variant="ghost" onClick={clearFilters}>
                        Clear filters
                    </Button>
                )}
            </div>

            {hasRangeError && (
                <FormAlert tone="warning" title="The From date is after the To date.">
                    Pick a From date on or before the To date to see results.
                </FormAlert>
            )}

            <p className="sr-only" aria-live="polite">
                {announcement}
            </p>

            <DataTable
                label="My appointments"
                columns={buildColumns((id) => updateParam('appointment', id))}
                rows={hasRangeError ? [] : rows}
                rowKey={(row) => row.id}
                isLoading={pages.isPending}
                error={pages.error}
                onRetry={() => void pages.refetch()}
                selectedKey={openAppointmentId}
                empty={{
                    icon: ClipboardList,
                    title: hasFilters ? 'No appointments match' : 'No appointments yet',
                    message: hasFilters
                        ? 'Change the status or dates to see more.'
                        : 'Look up a facility by its booking code to book your first slot.',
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
                <CarrierAppointmentDrawer
                    key={openAppointmentId}
                    appointmentId={openAppointmentId}
                    onClose={() => updateParam('appointment', null)}
                />
            )}
        </div>
    );
}
