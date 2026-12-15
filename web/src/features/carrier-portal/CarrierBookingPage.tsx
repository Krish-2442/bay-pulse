import { CalendarPlus, ChevronLeft, ChevronRight, Package, Search, Snowflake } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { Button } from '../../components/Button';
import type { DoorType } from '../../components/DoorTypeChip';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { SelectField } from '../../components/SelectField';
import { TextField } from '../../components/TextField';
import { formatDuration, formatLocalDay, formatLocalTime } from '../yard-board/facilityTime';
import { LiveIndicator } from '../yard-board/LiveIndicator';
import { useNow } from '../yard-board/useNow';
import { AvailabilityGrid } from './AvailabilityGrid';
import { BookingDialog } from './BookingDialog';
import {
    addCalendarDays,
    bookingWindowFor,
    canStartRange,
    clampToWindow,
    hasErrorCode,
    normalizeBookingCode,
    rangeEndsAt,
    readHorizonError,
    readLocalDate,
    slotStateOf,
} from './bookingRules';
import type { Availability, BookingWindow, FacilityPolicy } from './bookingRules';
import { useFacilityLookup } from './carrierQueries';
import { FacilityPolicyCard } from './FacilityPolicyCard';
import { useLiveAvailability } from './useLiveAvailability';

type PageParam = 'code' | 'date' | 'door';

const DOOR_TYPE_OPTIONS: { value: DoorType; label: string }[] = [
    { value: 'DRY', label: 'Dry' },
    { value: 'REEFER', label: 'Cold-chain' },
];

// Re-checks the 30-minute notice rule as the clock moves, so slots close on screen by themselves
const NOW_TICK_MS = 30_000;
const GRID_SKELETON = [0, 1, 2, 3, 4, 5, 6, 7];

function readDoorType(value: string | null): DoorType {
    return value === 'REEFER' ? 'REEFER' : 'DRY';
}

function DoorTypeToggle({
    value,
    onChange,
}: {
    value: DoorType;
    onChange: (next: DoorType) => void;
}) {
    return (
        <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-body font-medium text-ink-1">Door type</legend>
            <div className="inline-flex w-fit items-center rounded-md border border-line bg-surface p-0.5">
                {DOOR_TYPE_OPTIONS.map((option) => {
                    const isSelected = option.value === value;
                    const Icon = option.value === 'REEFER' ? Snowflake : Package;
                    const stateClass = isSelected
                        ? 'bg-active font-medium text-ink-1'
                        : 'text-ink-3 hover:bg-hover hover:text-ink-1';

                    return (
                        <button
                            key={option.value}
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() => onChange(option.value)}
                            className={`inline-flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-body ${stateClass}`}
                        >
                            <Icon className="size-4" aria-hidden="true" />
                            {option.label}
                        </button>
                    );
                })}
            </div>
        </fieldset>
    );
}

interface DayPickerProps {
    date: string;
    bookingWindow: BookingWindow;
    onChange: (date: string) => void;
}

interface BookingRequest {
    startsAt: string;
    slotCount: number;
    doorType: DoorType;
}

function DayPicker({ date, bookingWindow, onChange }: DayPickerProps) {
    return (
        <div className="flex items-end gap-1.5">
            <Button
                variant="secondary"
                aria-label="Previous day"
                disabled={date <= bookingWindow.today}
                onClick={() => onChange(addCalendarDays(date, -1))}
                className="px-2"
                icon={<ChevronLeft className="size-4" aria-hidden="true" />}
            />
            <TextField
                label="Day (facility time)"
                type="date"
                value={date}
                min={bookingWindow.today}
                max={bookingWindow.lastBookableDate}
                onChange={(event) => {
                    const picked = readLocalDate(event.target.value);

                    if (picked !== null) {
                        onChange(clampToWindow(picked, bookingWindow));
                    }
                }}
                inputClassName="tabular-nums"
            />
            <Button
                variant="secondary"
                aria-label="Next day"
                disabled={date >= bookingWindow.lastBookableDate}
                onClick={() => onChange(addCalendarDays(date, 1))}
                className="px-2"
                icon={<ChevronRight className="size-4" aria-hidden="true" />}
            />
        </div>
    );
}

// A calm explanation instead of an empty grid that looks broken
function NoSlotsNotice({
    grid,
    doorType,
    nowMs,
}: {
    grid: Availability;
    doorType: DoorType;
    nowMs: number;
}) {
    const states = grid.slots.map((slot) => slotStateOf(slot, nowMs));

    if (grid.slots.length === 0 || states.every((state) => state === 'too-soon')) {
        return (
            <FormAlert tone="info" title="No slots left to book on this day.">
                Bookings need at least 30 minutes of notice. Try the next day.
            </FormAlert>
        );
    }

    if (states.some((state) => state === 'available')) {
        return null;
    }

    if (doorType === 'REEFER') {
        return (
            <FormAlert tone="info" title="No cold-chain door takes bookings on this day.">
                Every cold-chain door is booked, or the operator's current plan only opens some
                doors to online booking. Try Dry doors or another day.
            </FormAlert>
        );
    }

    return (
        <FormAlert tone="info" title="Every Dry door is booked on this day.">
            Try another day; the grid updates by itself when a slot frees up.
        </FormAlert>
    );
}

export function CarrierBookingPage() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const nowMs = useNow(NOW_TICK_MS);
    const code = normalizeBookingCode(searchParams.get('code') ?? '');
    const doorType = readDoorType(searchParams.get('door'));
    const [codeText, setCodeText] = useState(code ?? '');
    const [codeError, setCodeError] = useState<string | undefined>(undefined);
    const [slotCount, setSlotCount] = useState(1);
    const [pickedStart, setPickedStart] = useState<string | null>(null);
    // Frozen when the dialog opens, so a live grid update cannot unmount it (and lose its key) mid-request
    const [bookingRequest, setBookingRequest] = useState<BookingRequest | null>(null);

    const lookup = useFacilityLookup(code);
    const policy: FacilityPolicy | null = lookup.data ?? null;
    const bookingWindow = policy === null ? null : bookingWindowFor(policy, nowMs);
    const date =
        bookingWindow === null
            ? null
            : (readLocalDate(searchParams.get('date')) ?? bookingWindow.today);
    const live = useLiveAvailability(policy?.id ?? null, date, doorType);
    const grid = live.availabilityQuery.data;
    const horizonError = readHorizonError(live.availabilityQuery.error);

    // The pick stays only while the grid still allows it; a live update can take it away
    let selectedStart: string | null = null;

    if (grid !== undefined && pickedStart !== null) {
        const startIndex = grid.slots.findIndex((slot) => slot.startsAt === pickedStart);

        if (canStartRange(grid.slots, startIndex, slotCount, grid.slotMinutes, nowMs)) {
            selectedStart = pickedStart;
        }
    }

    const selectionLost = pickedStart !== null && grid !== undefined && selectedStart === null;

    // One setSearchParams per action: separate calls in one click would overwrite each other
    function updateParams(changes: Partial<Record<PageParam, string | null>>): void {
        setPickedStart(null);
        setSearchParams((current) => {
            const next = new URLSearchParams(current);

            for (const [name, value] of Object.entries(changes)) {
                if (value === null || value === undefined || value === '') {
                    next.delete(name);
                } else {
                    next.set(name, value);
                }
            }

            return next;
        });
    }

    function handleLookup(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const normalized = normalizeBookingCode(codeText);

        if (normalized === null) {
            setCodeError('Booking codes have 8 letters or digits, like BHW1-7KQ2.');
            return;
        }

        setCodeError(undefined);
        setCodeText(normalized);
        setSlotCount(1);
        updateParams({ code: normalized, date: null });
    }

    return (
        <div className="mx-auto flex max-w-5xl flex-col gap-6">
            <div>
                <h1 className="text-page font-semibold">Book a dock slot</h1>
                <p className="mt-1 text-body text-ink-2">
                    Enter the booking code the warehouse shared with you, pick a day and a time, and
                    BayPulse reserves the first free door.
                </p>
            </div>

            <form noValidate onSubmit={handleLookup} className="flex flex-wrap items-end gap-3">
                <TextField
                    label="Booking code"
                    value={codeText}
                    placeholder="BHW1-7KQ2"
                    maxLength={11}
                    autoCapitalize="characters"
                    spellCheck={false}
                    onChange={(event) => setCodeText(event.target.value)}
                    error={codeError}
                    inputClassName="font-mono uppercase"
                />
                <Button
                    type="submit"
                    variant="secondary"
                    isLoading={lookup.isFetching && policy === null}
                    icon={<Search className="size-4" aria-hidden="true" />}
                >
                    Look up
                </Button>
            </form>

            {code !== null && lookup.isError && hasErrorCode(lookup.error, 'NOT_FOUND') && (
                <FormAlert tone="danger" title={`No facility uses booking code ${code}.`}>
                    Check the code with the warehouse. A facility whose operator is suspended is
                    hidden too.
                </FormAlert>
            )}
            {code !== null && lookup.isError && !hasErrorCode(lookup.error, 'NOT_FOUND') && (
                <ApiErrorAlert error={lookup.error} />
            )}

            {policy !== null && code !== null && bookingWindow !== null && date !== null && (
                <>
                    <FacilityPolicyCard policy={policy} bookingCode={code} nowMs={nowMs} />

                    <section className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 shadow-sm">
                        <div className="flex flex-wrap items-end justify-between gap-4">
                            <div className="flex flex-wrap items-end gap-4">
                                <DayPicker
                                    date={date}
                                    bookingWindow={bookingWindow}
                                    onChange={(next) => updateParams({ date: next })}
                                />
                                <DoorTypeToggle
                                    value={doorType}
                                    onChange={(next) => updateParams({ door: next })}
                                />
                                <SelectField
                                    label="Length"
                                    value={String(slotCount)}
                                    onChange={(event) => {
                                        setPickedStart(null);
                                        setSlotCount(Number(event.target.value));
                                    }}
                                >
                                    {Array.from(
                                        { length: policy.maxSlotsPerBooking },
                                        (_, i) => i + 1,
                                    ).map((count) => (
                                        <option key={count} value={String(count)}>
                                            {`${count} ${count === 1 ? 'slot' : 'slots'} · ${formatDuration(count * policy.slotMinutes)}`}
                                        </option>
                                    ))}
                                </SelectField>
                            </div>
                            <LiveIndicator
                                status={live.streamStatus}
                                lastUpdatedAt={live.lastUpdatedAt}
                            />
                        </div>

                        {/* Noon UTC of a YYYY-MM-DD, printed in UTC, is always that same calendar day */}
                        <p className="text-meta text-ink-3">
                            {formatLocalDay(`${date}T12:00:00Z`, 'UTC')} · bookable until{' '}
                            {formatLocalDay(`${bookingWindow.lastBookableDate}T12:00:00Z`, 'UTC')} ·
                            one day is loaded at a time
                        </p>

                        {horizonError !== null && (
                            <FormAlert
                                tone="warning"
                                title="That day is outside the booking window."
                            >
                                <span>
                                    You can book from {horizonError.today} to{' '}
                                    {horizonError.lastBookableDate}.{' '}
                                </span>
                                <Button
                                    variant="ghost"
                                    onClick={() =>
                                        updateParams({ date: horizonError.lastBookableDate })
                                    }
                                >
                                    Go to the last bookable day
                                </Button>
                            </FormAlert>
                        )}
                        {live.availabilityQuery.isError && horizonError === null && (
                            <div className="flex flex-col items-start gap-3">
                                <ApiErrorAlert error={live.availabilityQuery.error} />
                                <Button
                                    variant="secondary"
                                    onClick={() => void live.availabilityQuery.refetch()}
                                >
                                    Retry
                                </Button>
                            </div>
                        )}

                        {live.availabilityQuery.isPending && !live.availabilityQuery.isError && (
                            <div
                                aria-busy="true"
                                aria-label="Loading slots"
                                className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2"
                            >
                                {GRID_SKELETON.map((index) => (
                                    <div key={index} className="skeleton h-14 rounded-md" />
                                ))}
                            </div>
                        )}

                        {grid !== undefined && (
                            <>
                                <NoSlotsNotice grid={grid} doorType={doorType} nowMs={nowMs} />
                                <AvailabilityGrid
                                    slots={grid.slots}
                                    slotMinutes={grid.slotMinutes}
                                    slotCount={slotCount}
                                    selectedStart={selectedStart}
                                    nowMs={nowMs}
                                    onSelect={setPickedStart}
                                />
                            </>
                        )}

                        {selectionLost && (
                            <FormAlert
                                tone="warning"
                                title="The slot you picked is no longer free."
                            >
                                Another booking took it while you were looking. Pick another time.
                            </FormAlert>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                            <p className="text-body text-ink-2 tabular-nums">
                                {selectedStart === null
                                    ? 'Pick a start time to continue.'
                                    : `${formatLocalDay(selectedStart, policy.timezone)} · ${formatLocalTime(selectedStart, policy.timezone)}–${formatLocalTime(rangeEndsAt(selectedStart, slotCount, policy.slotMinutes), policy.timezone)}`}
                            </p>
                            <Button
                                disabled={selectedStart === null}
                                onClick={() => {
                                    if (selectedStart !== null) {
                                        setBookingRequest({
                                            startsAt: selectedStart,
                                            slotCount,
                                            doorType,
                                        });
                                    }
                                }}
                                icon={<CalendarPlus className="size-4" aria-hidden="true" />}
                            >
                                Book this slot
                            </Button>
                        </div>
                    </section>

                    {bookingRequest !== null && (
                        <BookingDialog
                            policy={policy}
                            doorType={bookingRequest.doorType}
                            startsAt={bookingRequest.startsAt}
                            slotCount={bookingRequest.slotCount}
                            onClose={() => setBookingRequest(null)}
                            onBooked={(appointment) => {
                                setBookingRequest(null);
                                void navigate(
                                    `/carrier/appointments?appointment=${appointment.id}`,
                                );
                            }}
                        />
                    )}
                </>
            )}
        </div>
    );
}
