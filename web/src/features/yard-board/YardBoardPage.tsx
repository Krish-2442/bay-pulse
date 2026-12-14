import { useQuery } from '@tanstack/react-query';
import { Clock, RefreshCw, Warehouse } from 'lucide-react';
import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { api } from '../../lib/apiClient';
import { AppointmentInspector } from './AppointmentInspector';
import { buildAxis, findAppointment } from './boardState';
import type { Facility, YardBoard } from './boardState';
import { DoorLanes } from './DoorLanes';
import { localDateOf, zoneLabel } from './facilityTime';
import { LiveIndicator } from './LiveIndicator';
import { useLiveYardBoard } from './useLiveYardBoard';
import type { LiveYardBoard } from './useLiveYardBoard';
import { useNow } from './useNow';
import { YardQueuePanel } from './YardQueuePanel';

const BROWSER_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FIELD_CLASSES =
    'h-9 rounded-md border border-line-input bg-input px-3 text-body text-ink-1 ' +
    'hover:border-line-input-hover focus-visible:border-focus';
// Delay counters and the now line move in whole minutes, so a 10 s tick is plenty
const BOARD_TICK_MS = 10_000;

interface BoardControlsProps {
    facilities: Facility[];
    facilityId: string | null;
    date: string;
    today: string;
    onFacilityChange: (facilityId: string) => void;
    onDateChange: (date: string) => void;
}

interface BoardPanelProps {
    live: LiveYardBoard;
    facility: Facility | null;
    nowMs: number;
    today: string;
    selectedId: string | null;
    onSelect: (appointmentId: string) => void;
}

function BoardControls({
    facilities,
    facilityId,
    date,
    today,
    onFacilityChange,
    onDateChange,
}: BoardControlsProps) {
    return (
        <div className="flex flex-wrap items-end gap-3">
            {facilities.length > 0 && (
                <label className="flex flex-col gap-1">
                    <span className="text-label font-semibold text-ink-3">Facility</span>
                    <select
                        value={facilityId ?? ''}
                        onChange={(event) => onFacilityChange(event.target.value)}
                        className={FIELD_CLASSES}
                    >
                        {facilities.map((facility) => (
                            <option key={facility.id} value={facility.id}>
                                {facility.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <label className="flex flex-col gap-1">
                <span className="text-label font-semibold text-ink-3">Date</span>
                <input
                    type="date"
                    value={date}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                        if (DATE_PATTERN.test(event.target.value)) {
                            onDateChange(event.target.value);
                        }
                    }}
                    className={`${FIELD_CLASSES} tabular-nums`}
                />
            </label>
            <Button
                variant="secondary"
                disabled={date === today}
                onClick={() => onDateChange(today)}
            >
                Today
            </Button>
        </div>
    );
}

function BoardSkeleton() {
    return (
        <div className="flex flex-col gap-px p-4" aria-busy="true" aria-label="Loading yard board">
            {[0, 1, 2, 3, 4, 5].map((row) => (
                <div key={row} className="skeleton h-row rounded-md" />
            ))}
        </div>
    );
}

function BoardBody({ live, facility, nowMs, today, selectedId, onSelect }: BoardPanelProps) {
    const { boardQuery } = live;

    if (boardQuery.isPending) {
        return <BoardSkeleton />;
    }

    // Keep showing the last good board when a background refetch fails; only error with no data
    if (boardQuery.data === undefined) {
        return (
            <div className="flex flex-col items-start gap-3 p-4">
                <ApiErrorAlert error={boardQuery.error} />
                <Button variant="secondary" onClick={() => void boardQuery.refetch()}>
                    Retry
                </Button>
            </div>
        );
    }

    const board: YardBoard = boardQuery.data;

    if (board.doors.length === 0) {
        return (
            <div className="flex flex-col items-center px-6 py-12 text-center">
                <Warehouse className="size-6 text-ink-3" aria-hidden="true" />
                <p className="mt-3 text-title font-medium text-ink-1">No dock doors yet</p>
                <p className="mt-1 text-body text-ink-2">
                    Add dock doors to this facility to see them as lanes here.
                </p>
            </div>
        );
    }

    return (
        <DoorLanes
            board={board}
            axis={buildAxis(facility, board)}
            nowMs={nowMs}
            isToday={board.date === today}
            freshIds={live.freshIds}
            selectedId={selectedId}
            onSelect={onSelect}
        />
    );
}

function NoFacilities() {
    return (
        <section className="rounded-lg border border-line bg-surface shadow-sm">
            <div className="flex flex-col items-center px-6 py-12 text-center">
                <Warehouse className="size-6 text-ink-3" aria-hidden="true" />
                <p className="mt-3 text-title font-medium text-ink-1">No facilities yet</p>
                <p className="mt-1 text-body text-ink-2">
                    An operator admin adds a facility and its dock doors first.
                </p>
            </div>
        </section>
    );
}

export function YardBoardPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const nowMs = useNow(BOARD_TICK_MS);

    const facilitiesQuery = useQuery({
        queryKey: ['facilities'],
        queryFn: () => api.get('/api/v1/facilities'),
    });
    const facilities = facilitiesQuery.data?.items ?? [];

    // A ?facility= link wins (platform admins have no facility list of their own)
    const facilityId = searchParams.get('facility') ?? facilities[0]?.id ?? null;
    const facility = facilities.find((item) => item.id === facilityId) ?? null;
    const timeZone = facility?.timezone ?? BROWSER_TIME_ZONE;
    const today = localDateOf(nowMs, timeZone);
    const dateParam = searchParams.get('date');
    const date = dateParam !== null && DATE_PATTERN.test(dateParam) ? dateParam : today;

    const live = useLiveYardBoard(facilityId, date, nowMs);
    const board = live.boardQuery.data;
    const selected =
        board === undefined || selectedId === null ? null : findAppointment(board, selectedId);

    function updateParam(name: 'facility' | 'date', value: string): void {
        setSelectedId(null);
        setSearchParams((current) => {
            const next = new URLSearchParams(current);
            next.set(name, value);
            return next;
        });
    }

    if (facilitiesQuery.isPending) {
        return <BoardSkeleton />;
    }

    if (facilitiesQuery.isError) {
        return (
            <div className="mx-auto flex max-w-6xl flex-col items-start gap-3">
                <ApiErrorAlert error={facilitiesQuery.error} />
                <Button variant="secondary" onClick={() => void facilitiesQuery.refetch()}>
                    Retry
                </Button>
            </div>
        );
    }

    if (facilityId === null) {
        return (
            <div className="mx-auto flex max-w-6xl flex-col gap-6">
                <h1 className="text-page font-semibold">Live Yard Board</h1>
                <NoFacilities />
            </div>
        );
    }

    const boardZone = board?.timezone ?? timeZone;

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-page font-semibold">Live Yard Board</h1>
                    <p className="mt-1 text-body text-ink-2">
                        {facility?.name ?? 'Facility'} ·{' '}
                        <span className="tabular-nums">{date}</span>
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-sunken px-2.5 py-1 text-meta text-ink-2">
                        <Clock className="size-3.5" aria-hidden="true" />
                        {zoneLabel(boardZone, nowMs)}
                    </span>
                    <LiveIndicator status={live.streamStatus} lastUpdatedAt={live.lastUpdatedAt} />
                    {live.isStale && (
                        <Button
                            variant="secondary"
                            icon={<RefreshCw className="size-4" />}
                            isLoading={live.boardQuery.isFetching}
                            onClick={() => void live.boardQuery.refetch()}
                        >
                            Refresh
                        </Button>
                    )}
                </div>
            </div>

            <BoardControls
                facilities={facilities}
                facilityId={facilityId}
                date={date}
                today={today}
                onFacilityChange={(value) => updateParam('facility', value)}
                onDateChange={(value) => updateParam('date', value)}
            />

            {live.streamStatus === 'reconnecting' && (
                <FormAlert tone="warning" title="Reconnecting...">
                    Live updates are paused. The board reloads as soon as the connection is back.
                </FormAlert>
            )}
            {live.streamStatus === 'unavailable' && (
                <FormAlert tone="warning" title="Live updates are off for this board">
                    The data below may be out of date. Use Refresh to reload it.
                </FormAlert>
            )}

            <div className={`flex flex-col gap-4 ${live.isStale ? 'opacity-75' : ''}`}>
                <section
                    aria-label="Door lanes"
                    className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm"
                >
                    <BoardBody
                        live={live}
                        facility={facility}
                        nowMs={nowMs}
                        today={today}
                        selectedId={selectedId}
                        onSelect={setSelectedId}
                    />
                </section>

                {board !== undefined && (
                    <div className="grid items-start gap-4 lg:grid-cols-2">
                        <YardQueuePanel
                            board={board}
                            nowMs={nowMs}
                            freshIds={live.freshIds}
                            selectedId={selectedId}
                            onSelect={setSelectedId}
                        />
                        <AppointmentInspector board={board} appointment={selected} nowMs={nowMs} />
                    </div>
                )}
            </div>

            <p className="sr-only" aria-live="polite">
                {live.announcement}
            </p>
        </div>
    );
}
