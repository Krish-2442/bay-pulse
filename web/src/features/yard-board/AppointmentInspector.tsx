import { MousePointerClick } from 'lucide-react';
import type { ReactNode } from 'react';

import { DoorTypeChip } from '../../components/DoorTypeChip';
import { StatusBadge } from '../../components/StatusBadge';
import { doorById, isDelayed } from './boardState';
import type { BoardAppointment, YardBoard } from './boardState';
import { formatDuration, formatLocalTime, minutesBetween } from './facilityTime';

interface AppointmentInspectorProps {
    board: YardBoard;
    appointment: BoardAppointment | null;
    nowMs: number;
}

interface DetailRow {
    label: string;
    value: ReactNode;
}

function localTimeOrDash(instant: string | null, timeZone: string): ReactNode {
    if (instant === null) {
        return <span className="text-ink-3">-</span>;
    }

    return <span className="tabular-nums">{formatLocalTime(instant, timeZone)}</span>;
}

function detentionValue(appointment: BoardAppointment, board: YardBoard, nowMs: number): ReactNode {
    if (appointment.detentionStartsAt === null) {
        return <span className="text-ink-3">Starts after check-in</span>;
    }

    const startsAt = formatLocalTime(appointment.detentionStartsAt, board.timezone);

    if (!isDelayed(appointment, nowMs)) {
        return <span className="tabular-nums">From {startsAt}</span>;
    }

    const running = minutesBetween(Date.parse(appointment.detentionStartsAt), nowMs);

    return (
        <span className="tabular-nums text-delayed">
            Running {formatDuration(running)} (since {startsAt})
        </span>
    );
}

function rowsFor(appointment: BoardAppointment, board: YardBoard, nowMs: number): DetailRow[] {
    const door = doorById(board, appointment.dockDoorId);
    const startsAt = formatLocalTime(appointment.startsAt, board.timezone);
    const endsAt = formatLocalTime(appointment.endsAt, board.timezone);

    return [
        {
            label: 'Status',
            value: (
                <StatusBadge
                    status={appointment.status}
                    isDelayed={isDelayed(appointment, nowMs)}
                />
            ),
        },
        { label: 'Carrier', value: appointment.carrierName },
        {
            label: 'Load reference',
            value: <span className="font-mono">{appointment.loadReference}</span>,
        },
        {
            label: 'Door',
            value: (
                <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{door?.code ?? '-'}</span>
                    {door !== null && <DoorTypeChip doorType={door.doorType} />}
                </span>
            ),
        },
        { label: 'Slot', value: <span className="tabular-nums">{`${startsAt}–${endsAt}`}</span> },
        {
            label: 'Pallets',
            value: <span className="tabular-nums">{appointment.palletCount}</span>,
        },
        { label: 'Checked in', value: localTimeOrDash(appointment.checkedInAt, board.timezone) },
        { label: 'Detention', value: detentionValue(appointment, board, nowMs) },
        { label: 'Booking type', value: appointment.isWalkIn ? 'Walk-in' : 'Booked' },
    ];
}

export function AppointmentInspector({ board, appointment, nowMs }: AppointmentInspectorProps) {
    return (
        <section
            aria-labelledby="inspector-title"
            className="rounded-lg border border-line bg-surface shadow-sm"
        >
            <h2
                id="inspector-title"
                className="border-b border-line px-4 py-3 text-title font-semibold"
            >
                Appointment details
            </h2>
            {appointment === null ? (
                <div className="flex flex-col items-center px-6 py-12 text-center">
                    <MousePointerClick className="size-6 text-ink-3" aria-hidden="true" />
                    <p className="mt-3 text-title font-medium text-ink-1">Nothing selected</p>
                    <p className="mt-1 text-body text-ink-2">
                        Select a tile or a queued truck. Times are facility-local.
                    </p>
                </div>
            ) : (
                <dl className="divide-y divide-line">
                    {rowsFor(appointment, board, nowMs).map((row) => (
                        <div key={row.label} className="grid grid-cols-3 gap-4 px-4 py-2.5">
                            <dt className="text-ink-3">{row.label}</dt>
                            <dd className="col-span-2 min-w-0 break-words text-ink-1">
                                {row.value}
                            </dd>
                        </div>
                    ))}
                </dl>
            )}
        </section>
    );
}
