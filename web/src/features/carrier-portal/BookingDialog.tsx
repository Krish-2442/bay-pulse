import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { Button } from '../../components/Button';
import { DoorTypeChip } from '../../components/DoorTypeChip';
import type { DoorType } from '../../components/DoorTypeChip';
import { Modal } from '../../components/Modal';
import { Money } from '../../components/Money';
import { TextField } from '../../components/TextField';
import { api, fieldError, newIdempotencyKey } from '../../lib/apiClient';
import { ActionErrorAlert } from '../appointments/ActionErrorAlert';
import { appointmentKeys } from '../appointments/appointmentQueries';
import {
    isFinalIdempotentAnswer,
    loadReferenceError,
    palletCountError,
} from '../appointments/appointmentRules';
import type { Appointment } from '../appointments/appointmentRules';
import { formatDuration, formatLocalDay, formatLocalTime } from '../yard-board/facilityTime';
import { isSlotConflict, rangeEndsAt } from './bookingRules';
import type { FacilityPolicy } from './bookingRules';
import { carrierKeys } from './carrierQueries';

interface BookingDialogProps {
    policy: FacilityPolicy;
    doorType: DoorType;
    startsAt: string;
    slotCount: number;
    onClose: () => void;
    onBooked: (appointment: Appointment) => void;
}

interface BookingErrors {
    palletCount?: string;
    loadReference?: string;
}

interface SummaryRow {
    label: string;
    value: ReactNode;
}

function validate(palletText: string, loadReference: string): BookingErrors {
    const errors: BookingErrors = {};
    const palletProblem = palletCountError(palletText);
    const loadReferenceProblem = loadReferenceError(loadReference);

    if (palletProblem !== undefined) {
        errors.palletCount = palletProblem;
    }

    if (loadReferenceProblem !== undefined) {
        errors.loadReference = loadReferenceProblem;
    }

    return errors;
}

function summaryRowsFor(props: BookingDialogProps): SummaryRow[] {
    const { policy, doorType, startsAt, slotCount } = props;
    const endsAt = rangeEndsAt(startsAt, slotCount, policy.slotMinutes);
    const timeRange = `${formatLocalTime(startsAt, policy.timezone)}–${formatLocalTime(endsAt, policy.timezone)}`;

    return [
        { label: 'Facility', value: policy.name },
        { label: 'Date', value: formatLocalDay(startsAt, policy.timezone) },
        {
            label: 'Time (facility)',
            value: (
                <span className="tabular-nums">
                    {timeRange} · {formatDuration(slotCount * policy.slotMinutes)}
                </span>
            ),
        },
        { label: 'Door type', value: <DoorTypeChip doorType={doorType} /> },
    ];
}

export function BookingDialog(props: BookingDialogProps) {
    const { policy, doorType, startsAt, slotCount, onClose, onBooked } = props;
    const queryClient = useQueryClient();
    const formId = useId();
    // Mounted once per open dialog, so one key covers one booking: a double click, a network retry
    // and the client's silent 401 refresh-and-retry all resend it and get the stored replay
    const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
    const [palletText, setPalletText] = useState('');
    const [loadReference, setLoadReference] = useState('');
    const [errors, setErrors] = useState<BookingErrors>({});

    const mutation = useMutation({
        mutationFn: () =>
            api.post('/api/v1/facilities/{fid}/appointments', {
                pathParams: { fid: policy.id },
                body: {
                    startsAt,
                    doorType,
                    slotCount,
                    palletCount: Number(palletText.trim()),
                    loadReference: loadReference.trim(),
                },
                idempotencyKey,
            }),
        onSuccess: (appointment) => {
            void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
            void queryClient.invalidateQueries({ queryKey: carrierKeys.availability(policy.id) });
            onBooked(appointment);
        },
        onError: (error) => {
            if (isFinalIdempotentAnswer(error)) {
                setIdempotencyKey(newIdempotencyKey());
            }

            // Someone else took the slot or the day filled up: the grid behind this dialog reloads
            if (isSlotConflict(error)) {
                void queryClient.invalidateQueries({
                    queryKey: carrierKeys.availability(policy.id),
                });
            }
        },
    });

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const nextErrors = validate(palletText, loadReference);
        setErrors(nextErrors);

        if (Object.keys(nextErrors).length > 0) {
            return;
        }

        mutation.mutate();
    }

    return (
        <Modal
            title="Book a dock appointment"
            size="form"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button type="submit" form={formId} isLoading={mutation.isPending}>
                        Confirm booking
                    </Button>
                </>
            }
        >
            <form id={formId} noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
                <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 rounded-md border border-line bg-sunken px-3 py-2.5 text-body">
                    {summaryRowsFor(props).map((row) => (
                        <div key={row.label} className="contents">
                            <dt className="text-ink-3">{row.label}</dt>
                            <dd className="col-span-2 min-w-0 text-ink-1">{row.value}</dd>
                        </div>
                    ))}
                </dl>

                <p className="text-body text-ink-2">
                    BayPulse assigns the first free door of this type. Free to cancel until{' '}
                    {formatDuration(policy.lateCancelWindowMinutes)} before the start; later cancels
                    cost <Money paise={policy.lateCancelFeePaise} />, and a no-show costs{' '}
                    <Money paise={policy.noShowFeePaise} />.
                </p>

                <div className="grid gap-4 sm:grid-cols-2">
                    <TextField
                        label="Pallets"
                        inputMode="numeric"
                        value={palletText}
                        onChange={(event) => setPalletText(event.target.value)}
                        error={errors.palletCount ?? fieldError(mutation.error, 'palletCount')}
                        inputClassName="tabular-nums"
                    />
                    <TextField
                        label="Load reference"
                        value={loadReference}
                        maxLength={40}
                        placeholder="PO-48213"
                        onChange={(event) => setLoadReference(event.target.value)}
                        error={errors.loadReference ?? fieldError(mutation.error, 'loadReference')}
                        inputClassName="font-mono"
                    />
                </div>

                <ActionErrorAlert error={mutation.error} timeZone={policy.timezone} />
            </form>
        </Modal>
    );
}
