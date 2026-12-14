import { Truck } from 'lucide-react';

import { StatusBadge } from '../../components/StatusBadge';
import { doorById, isDelayed } from './boardState';
import type { BoardAppointment, YardBoard } from './boardState';
import { formatDuration, formatLocalTime, minutesBetween } from './facilityTime';

interface YardQueuePanelProps {
    board: YardBoard;
    nowMs: number;
    freshIds: ReadonlySet<string>;
    selectedId: string | null;
    onSelect: (appointmentId: string) => void;
}

interface QueueRowProps {
    appointment: BoardAppointment;
    board: YardBoard;
    nowMs: number;
    isFresh: boolean;
    isSelected: boolean;
    onSelect: (appointmentId: string) => void;
}

function QueueRow({ appointment, board, nowMs, isFresh, isSelected, onSelect }: QueueRowProps) {
    const door = doorById(board, appointment.dockDoorId);
    const checkedInAt = appointment.checkedInAt ?? appointment.startsAt;
    const waitingMinutes = minutesBetween(Date.parse(checkedInAt), nowMs);
    const rowState = isSelected ? 'bg-selected' : 'hover:bg-hover';
    const freshClass = isFresh ? 'sse-fresh' : '';

    return (
        <li>
            <button
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelect(appointment.id)}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-left ${rowState} ${freshClass}`}
            >
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body font-medium text-ink-1">
                        {appointment.carrierName}
                    </span>
                    <span className="flex items-center gap-2 text-meta text-ink-3">
                        <span className="font-mono">{appointment.loadReference}</span>
                        <span>·</span>
                        <span>
                            Door <span className="font-mono">{door?.code ?? '-'}</span>
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">
                            In at {formatLocalTime(checkedInAt, board.timezone)}
                        </span>
                    </span>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                    <StatusBadge
                        status={appointment.status}
                        isDelayed={isDelayed(appointment, nowMs)}
                    />
                    <span className="text-meta tabular-nums text-ink-2">
                        Waiting {formatDuration(waitingMinutes)}
                    </span>
                </div>
            </button>
        </li>
    );
}

// Trucks checked in at the gate but not yet at a door, oldest check-in first (server order)
export function YardQueuePanel({
    board,
    nowMs,
    freshIds,
    selectedId,
    onSelect,
}: YardQueuePanelProps) {
    const count = board.yardQueue.length;

    return (
        <section
            aria-labelledby="yard-queue-title"
            className="rounded-lg border border-line bg-surface shadow-sm"
        >
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <h2 id="yard-queue-title" className="text-title font-semibold">
                    Yard queue
                </h2>
                <span className="text-meta tabular-nums text-ink-3">
                    {count} {count === 1 ? 'truck' : 'trucks'} waiting
                </span>
            </div>
            {count === 0 ? (
                <div className="flex flex-col items-center px-6 py-12 text-center">
                    <Truck className="size-6 text-ink-3" aria-hidden="true" />
                    <p className="mt-3 text-title font-medium text-ink-1">No trucks waiting</p>
                    <p className="mt-1 text-body text-ink-2">
                        Checked-in trucks appear here until they reach a door.
                    </p>
                </div>
            ) : (
                <ul className="divide-y divide-line">
                    {board.yardQueue.map((appointment) => (
                        <QueueRow
                            key={appointment.id}
                            appointment={appointment}
                            board={board}
                            nowMs={nowMs}
                            isFresh={freshIds.has(appointment.id)}
                            isSelected={appointment.id === selectedId}
                            onSelect={onSelect}
                        />
                    ))}
                </ul>
            )}
        </section>
    );
}
