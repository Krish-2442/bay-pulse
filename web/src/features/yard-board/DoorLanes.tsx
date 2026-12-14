import { useEffect, useRef } from 'react';
import { CircleSlash } from 'lucide-react';

import { DoorTypeChip } from '../../components/DoorTypeChip';
import { statusAppearance } from '../../components/StatusBadge';
import { useTheme } from '../../theme/ThemeProvider';
import { isDelayed, spanOnDay } from './boardState';
import type { BoardAppointment, BoardDoor, MinuteSpan, YardBoard } from './boardState';
import { formatDuration, formatLocalTime, localMinutesOf, minutesBetween } from './facilityTime';

interface DoorLanesProps {
    board: YardBoard;
    axis: MinuteSpan;
    nowMs: number;
    isToday: boolean;
    freshIds: ReadonlySet<string>;
    selectedId: string | null;
    onSelect: (appointmentId: string) => void;
}

interface LaneGeometry {
    axis: MinuteSpan;
    hourWidth: number;
    laneWidth: number;
}

interface AppointmentTileProps {
    appointment: BoardAppointment;
    board: YardBoard;
    geometry: LaneGeometry;
    nowMs: number;
    isFresh: boolean;
    isSelected: boolean;
    isCompact: boolean;
    onSelect: (appointmentId: string) => void;
}

const DOOR_COLUMN_PX = 216;
const HOUR_WIDTH_PX = { comfortable: 112, compact: 88 };
const MIN_TILE_PX = 12;
// Hours of context kept to the left of the now line when today's board first opens
const NOW_SCROLL_LEAD_HOURS = 2;

function offsetPx(minute: number, geometry: LaneGeometry): number {
    return ((minute - geometry.axis.start) / 60) * geometry.hourWidth;
}

function hourLabel(minute: number): string {
    return `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:00`;
}

function hourMarks(axis: MinuteSpan): number[] {
    const marks: number[] = [];

    for (let minute = axis.start; minute < axis.end; minute += 60) {
        marks.push(minute);
    }

    return marks;
}

function isClosed(appointment: BoardAppointment): boolean {
    return appointment.status === 'CANCELLED' || appointment.status === 'NO_SHOW';
}

// Cancelled and no-show bookings no longer hold their slot, so live bookings paint on top of them
function paintOrder(appointments: BoardAppointment[]): BoardAppointment[] {
    const closed = appointments.filter((item) => isClosed(item));
    const open = appointments.filter((item) => !isClosed(item));

    return [...closed, ...open];
}

function detentionText(appointment: BoardAppointment, nowMs: number): string | null {
    if (!isDelayed(appointment, nowMs) || appointment.detentionStartsAt === null) {
        return null;
    }

    const minutes = minutesBetween(Date.parse(appointment.detentionStartsAt), nowMs);

    return `+${formatDuration(minutes)}`;
}

function AppointmentTile({
    appointment,
    board,
    geometry,
    nowMs,
    isFresh,
    isSelected,
    isCompact,
    onSelect,
}: AppointmentTileProps) {
    const delayed = isDelayed(appointment, nowMs);
    const { label, Icon, toneClasses } = statusAppearance(appointment.status, delayed);
    const span = spanOnDay(appointment, board.date, board.timezone);
    const left = offsetPx(Math.max(span.start, geometry.axis.start), geometry);
    const right = offsetPx(Math.min(span.end, geometry.axis.end), geometry);
    const width = Math.max(right - left, MIN_TILE_PX);

    const startLabel = formatLocalTime(appointment.startsAt, board.timezone);
    const endLabel = formatLocalTime(appointment.endsAt, board.timezone);
    const slot = `${startLabel}–${endLabel}`;
    const detention = detentionText(appointment, nowMs);
    const summaryParts = [
        label,
        appointment.carrierName,
        appointment.loadReference,
        `${appointment.palletCount} pallets`,
        slot,
    ];

    if (detention !== null) {
        summaryParts.push(`detention ${detention}`);
    }

    const summary = summaryParts.join(' · ');
    const freshClass = isFresh ? 'sse-fresh' : '';

    return (
        <li className="absolute inset-y-0.5" style={{ left, width }}>
            <button
                type="button"
                aria-label={summary}
                aria-pressed={isSelected}
                title={summary}
                onClick={() => onSelect(appointment.id)}
                className={`relative flex h-full w-full flex-col justify-center overflow-hidden rounded-md border px-1.5 text-left ${toneClasses} ${freshClass}`}
            >
                <span className="flex min-w-0 items-center gap-1 text-label font-semibold">
                    <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{appointment.carrierName}</span>
                    {detention !== null && (
                        <span className="ml-auto shrink-0 tabular-nums">{detention}</span>
                    )}
                </span>
                {!isCompact && (
                    <span className="flex min-w-0 items-center gap-1.5 text-label font-normal">
                        <span className="truncate font-mono">{appointment.loadReference}</span>
                        <span className="ml-auto shrink-0 tabular-nums">
                            {appointment.palletCount} plt
                        </span>
                    </span>
                )}
                {isSelected && (
                    <span
                        className="absolute inset-x-0 bottom-0 h-0.5 bg-accent"
                        aria-hidden="true"
                    />
                )}
            </button>
        </li>
    );
}

function DoorCell({ door }: { door: BoardDoor }) {
    return (
        <div
            className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-line bg-surface px-cell"
            style={{ width: DOOR_COLUMN_PX }}
        >
            <span className="w-10 font-mono text-body font-semibold text-ink-1">{door.code}</span>
            <DoorTypeChip doorType={door.doorType} />
            {!door.isActive && (
                <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-dashed border-cancelled-line bg-cancelled-subtle px-2 text-label font-semibold text-cancelled">
                    <CircleSlash className="size-3.5" aria-hidden="true" />
                    Inactive
                </span>
            )}
        </div>
    );
}

export function DoorLanes({
    board,
    axis,
    nowMs,
    isToday,
    freshIds,
    selectedId,
    onSelect,
}: DoorLanesProps) {
    const { density } = useTheme();
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrolledFor = useRef<string | null>(null);

    const hourWidth = HOUR_WIDTH_PX[density];
    const laneWidth = ((axis.end - axis.start) / 60) * hourWidth;
    const geometry: LaneGeometry = { axis, hourWidth, laneWidth };
    const isCompact = density === 'compact';

    const nowMinute = localMinutesOf(nowMs, board.timezone);
    const showNowLine = isToday && nowMinute >= axis.start && nowMinute <= axis.end;
    const nowLeft = showNowLine ? DOOR_COLUMN_PX + offsetPx(nowMinute, geometry) : null;

    // Bring the now line into view once per facility and date, never on every clock tick
    useEffect(() => {
        const key = `${board.facilityId}:${board.date}`;
        const container = scrollRef.current;

        if (nowLeft === null || container === null || scrolledFor.current === key) {
            return;
        }

        scrolledFor.current = key;
        container.scrollLeft = Math.max(
            0,
            nowLeft - DOOR_COLUMN_PX - NOW_SCROLL_LEAD_HOURS * hourWidth,
        );
    }, [board.facilityId, board.date, nowLeft, hourWidth]);

    return (
        <div ref={scrollRef} className="overflow-x-auto">
            <div className="relative table-stretch" style={{ width: DOOR_COLUMN_PX + laneWidth }}>
                <div className="flex h-row border-b border-line bg-table-head">
                    <div
                        className="sticky left-0 z-10 flex shrink-0 items-center border-r border-line bg-table-head px-cell text-label font-semibold text-ink-3"
                        style={{ width: DOOR_COLUMN_PX }}
                    >
                        Door
                    </div>
                    <div className="relative" style={{ width: laneWidth }} aria-hidden="true">
                        {hourMarks(axis).map((minute) => (
                            <span
                                key={minute}
                                className="absolute inset-y-0 flex items-center pl-1.5 text-label tabular-nums text-ink-3"
                                style={{ left: offsetPx(minute, geometry) }}
                            >
                                {hourLabel(minute)}
                            </span>
                        ))}
                    </div>
                </div>

                {hourMarks(axis).map((minute) => (
                    <div
                        key={minute}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 border-l border-line"
                        style={{ left: DOOR_COLUMN_PX + offsetPx(minute, geometry) }}
                    />
                ))}

                {board.doors.map((door) => (
                    <div key={door.id} className="flex h-row border-b border-line last:border-b-0">
                        <DoorCell door={door} />
                        <ul
                            aria-label={`Door ${door.code} bookings`}
                            className={`relative ${door.isActive ? '' : 'slot-hatch'}`}
                            style={{ width: laneWidth }}
                        >
                            {paintOrder(door.appointments).map((appointment) => (
                                <AppointmentTile
                                    key={appointment.id}
                                    appointment={appointment}
                                    board={board}
                                    geometry={geometry}
                                    nowMs={nowMs}
                                    isFresh={freshIds.has(appointment.id)}
                                    isSelected={appointment.id === selectedId}
                                    isCompact={isCompact}
                                    onSelect={onSelect}
                                />
                            ))}
                        </ul>
                    </div>
                ))}

                {nowLeft !== null && (
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 w-0.5 bg-slot-now"
                        style={{ left: nowLeft - 1 }}
                    />
                )}
            </div>
        </div>
    );
}
