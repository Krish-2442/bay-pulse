import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { TextField } from '../../components/TextField';
import { api, newIdempotencyKey } from '../../lib/apiClient';
import { ActionErrorAlert } from '../appointments/ActionErrorAlert';
import { appointmentKeys } from '../appointments/appointmentQueries';
import { isFinalIdempotentAnswer } from '../appointments/appointmentRules';
import type { Appointment } from '../appointments/appointmentRules';
import {
    formatDuration,
    formatLocalDay,
    formatLocalTime,
    localDateOf,
} from '../yard-board/facilityTime';
import { LiveIndicator } from '../yard-board/LiveIndicator';
import { useNow } from '../yard-board/useNow';
import { AvailabilityGrid } from './AvailabilityGrid';
import {
    addCalendarDays,
    canStartRange,
    isInsideLateCancelWindow,
    isSlotConflict,
    lateCancelOpensAt,
    rangeEndsAt,
    readHorizonError,
    readLocalDate,
    slotCountOf,
} from './bookingRules';
import type { FacilityPolicy } from './bookingRules';
import { carrierKeys } from './carrierQueries';
import { useLiveAvailability } from './useLiveAvailability';

interface RescheduleDialogProps {
    appointment: Appointment;
    // Null when this session never looked the facility up: the server still enforces every rule
    policy: FacilityPolicy | null;
    onClose: () => void;
    onRescheduled: (appointment: Appointment) => void;
}

const NOW_TICK_MS = 30_000;

export function RescheduleDialog({
    appointment,
    policy,
    onClose,
    onRescheduled,
}: RescheduleDialogProps) {
    const queryClient = useQueryClient();
    const nowMs = useNow(NOW_TICK_MS);
    const timeZone = appointment.timezone;
    const today = localDateOf(nowMs, timeZone);
    // Same lifecycle as booking: one key per open dialog, replaced only after a final 4xx answer
    const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
    const [date, setDate] = useState(() => {
        const bookedDate = localDateOf(appointment.startsAt, timeZone);
        return bookedDate < today ? today : bookedDate;
    });
    const [pickedStart, setPickedStart] = useState<string | null>(null);

    const live = useLiveAvailability(appointment.facilityId, date, appointment.doorType);
    const grid = live.availabilityQuery.data;
    const horizonError = readHorizonError(live.availabilityQuery.error);
    const lastBookableDate =
        policy === null
            ? horizonError?.lastBookableDate
            : addCalendarDays(today, policy.bookingHorizonDays - 1);
    const windowOpen =
        policy !== null &&
        isInsideLateCancelWindow(appointment.startsAt, policy.lateCancelWindowMinutes, nowMs);
    const slotCount = grid === undefined ? null : slotCountOf(appointment, grid.slotMinutes);

    let selectedStart: string | null = null;

    if (grid !== undefined && slotCount !== null && pickedStart !== null) {
        const startIndex = grid.slots.findIndex((slot) => slot.startsAt === pickedStart);
        const isSameTime = pickedStart === appointment.startsAt;

        if (
            !isSameTime &&
            canStartRange(grid.slots, startIndex, slotCount, grid.slotMinutes, nowMs)
        ) {
            selectedStart = pickedStart;
        }
    }

    const mutation = useMutation({
        mutationFn: (request: { startsAt: string; slotCount: number }) =>
            api.post('/api/v1/appointments/{id}/reschedule', {
                pathParams: { id: appointment.id },
                body: request,
                idempotencyKey,
            }),
        onSuccess: (updated) => {
            queryClient.setQueryData(appointmentKeys.detail(updated.id), updated);
            void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
            void queryClient.invalidateQueries({
                queryKey: carrierKeys.availability(appointment.facilityId),
            });
            onRescheduled(updated);
        },
        onError: (error) => {
            if (isFinalIdempotentAnswer(error)) {
                setIdempotencyKey(newIdempotencyKey());
            }

            if (isSlotConflict(error)) {
                void queryClient.invalidateQueries({
                    queryKey: carrierKeys.availability(appointment.facilityId),
                });
            }
        },
    });

    function changeDate(value: string): void {
        const picked = readLocalDate(value);

        if (picked !== null) {
            setPickedStart(null);
            setDate(picked);
        }
    }

    const currentSlot = `${formatLocalDay(appointment.startsAt, timeZone)} · ${formatLocalTime(appointment.startsAt, timeZone)}–${formatLocalTime(appointment.endsAt, timeZone)}`;

    return (
        <Modal
            title={`Reschedule load ${appointment.loadReference}`}
            size="form"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Keep current time
                    </Button>
                    <Button
                        disabled={selectedStart === null || slotCount === null || windowOpen}
                        isLoading={mutation.isPending}
                        onClick={() => {
                            if (selectedStart !== null && slotCount !== null) {
                                mutation.mutate({ startsAt: selectedStart, slotCount });
                            }
                        }}
                    >
                        Move booking
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-4">
                <p className="text-body text-ink-2">
                    Now booked for <span className="tabular-nums">{currentSlot}</span> (facility
                    time). The booking keeps its length and door type; BayPulse picks the first free
                    door at the new time.
                </p>

                {windowOpen && policy !== null && (
                    <FormAlert tone="warning" title="Rescheduling has closed for this booking.">
                        The late-cancel window ({formatDuration(policy.lateCancelWindowMinutes)}{' '}
                        before the start) opened at{' '}
                        {formatLocalTime(
                            lateCancelOpensAt(appointment.startsAt, policy.lateCancelWindowMinutes),
                            timeZone,
                        )}
                        . You can still cancel, but the late-cancel fee applies.
                    </FormAlert>
                )}

                {!windowOpen && (
                    <>
                        <div className="flex flex-wrap items-end justify-between gap-3">
                            <TextField
                                label="New day (facility time)"
                                type="date"
                                value={date}
                                min={today}
                                max={lastBookableDate}
                                onChange={(event) => changeDate(event.target.value)}
                                inputClassName="tabular-nums"
                            />
                            <LiveIndicator
                                status={live.streamStatus}
                                lastUpdatedAt={live.lastUpdatedAt}
                            />
                        </div>

                        {horizonError !== null && (
                            <FormAlert
                                tone="warning"
                                title="That day is outside the booking window."
                            >
                                Pick a day from {horizonError.today} to{' '}
                                {horizonError.lastBookableDate}.
                            </FormAlert>
                        )}
                        {live.availabilityQuery.isError && horizonError === null && (
                            <ApiErrorAlert error={live.availabilityQuery.error} />
                        )}
                        {live.availabilityQuery.isPending && !live.availabilityQuery.isError && (
                            <div
                                aria-busy="true"
                                aria-label="Loading slots"
                                className="skeleton h-28 rounded-md"
                            />
                        )}

                        {grid !== undefined && slotCount !== null && (
                            <AvailabilityGrid
                                slots={grid.slots}
                                slotMinutes={grid.slotMinutes}
                                slotCount={slotCount}
                                selectedStart={selectedStart}
                                nowMs={nowMs}
                                onSelect={setPickedStart}
                            />
                        )}

                        {selectedStart !== null && slotCount !== null && grid !== undefined && (
                            <p className="text-body text-ink-1 tabular-nums">
                                New time: {formatLocalDay(selectedStart, timeZone)} ·{' '}
                                {formatLocalTime(selectedStart, timeZone)}–
                                {formatLocalTime(
                                    rangeEndsAt(selectedStart, slotCount, grid.slotMinutes),
                                    timeZone,
                                )}
                            </p>
                        )}
                    </>
                )}

                <ActionErrorAlert error={mutation.error} timeZone={timeZone} />
            </div>
        </Modal>
    );
}
