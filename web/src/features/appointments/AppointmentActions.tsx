import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Button } from '../../components/Button';
import { FormAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { Money } from '../../components/Money';
import { SelectField } from '../../components/SelectField';
import { TextAreaField } from '../../components/TextAreaField';
import { TextField } from '../../components/TextField';
import { ApiError, fieldError } from '../../lib/apiClient';
import { useDoors } from '../settings/facilityQueries';
import { formatDuration } from '../yard-board/facilityTime';
import { ActionErrorAlert } from './ActionErrorAlert';
import {
    appointmentKeys,
    refreshAfterChange,
    runYardAction,
    useAppointmentEvents,
} from './appointmentQueries';
import {
    ACTION_DONE_MESSAGES,
    canCancelStatus,
    canWaiveFeeStatus,
    isOpenStatus,
    NEXT_STEP_LABELS,
    nextStepFor,
    reasonError,
} from './appointmentRules';
import type { Appointment, Departure, YardAction } from './appointmentRules';

type ActionPanel = 'none' | 'move' | 'pallets' | 'cancel' | 'waive-fee';

interface AppointmentActionsProps {
    appointment: Appointment;
    canRunYard: boolean;
    isAdmin: boolean;
}

interface PanelProps {
    appointment: Appointment;
    isPending: boolean;
    error: unknown;
    onSubmit: (action: YardAction) => void;
    onClose: () => void;
}

const PALLET_PATTERN = /^\d{1,2}$/;

function DepartureSummary({ departure }: { departure: Departure }) {
    // Lumper is owed by the carrier; detention is owed to it, so it lowers the carrier's balance
    const netPaise = departure.lumperPaise - departure.detentionPaise;

    return (
        <section className="rounded-lg border border-line bg-sunken p-4">
            <h4 className="text-body font-semibold text-ink-1">Departure charges</h4>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-body">
                <dt className="text-ink-3">Dwell time</dt>
                <dd className="text-right tabular-nums">
                    {formatDuration(departure.dwellMinutes)}
                </dd>
                <dt className="text-ink-3">Detention blocks (15 min)</dt>
                <dd className="text-right tabular-nums">{departure.detentionBlocks}</dd>
                <dt className="text-ink-3">Lumper charge</dt>
                <dd className="text-right">
                    <Money paise={departure.lumperPaise} />
                </dd>
                <dt className="text-ink-3">Detention credit</dt>
                <dd className="text-right">
                    <Money paise={-departure.detentionPaise} />
                </dd>
                <dt className="border-t border-line pt-1.5 font-medium text-ink-1">
                    Net to carrier balance
                </dt>
                <dd className="border-t border-line pt-1.5 text-right font-semibold">
                    <Money paise={netPaise} />
                </dd>
            </dl>
        </section>
    );
}

function MoveDoorForm({ appointment, isPending, onSubmit, onClose }: PanelProps) {
    const doorsQuery = useDoors(appointment.facilityId);
    const [chosenId, setChosenId] = useState('');

    // Same rule as the API: another active door of the same type in the same facility
    const candidates = (doorsQuery.data?.items ?? []).filter(
        (door) =>
            door.isActive &&
            door.doorType === appointment.doorType &&
            door.id !== appointment.dockDoorId,
    );
    const selectedId = chosenId !== '' ? chosenId : (candidates[0]?.id ?? '');

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();

        if (selectedId !== '') {
            onSubmit({ kind: 'move', dockDoorId: selectedId });
        }
    }

    if (doorsQuery.isPending) {
        return <div className="skeleton h-9 rounded-md" aria-busy="true" />;
    }

    if (candidates.length === 0) {
        return (
            <FormAlert tone="info" title="No other door can take this truck.">
                Moves need another active door of the same type in this facility.
            </FormAlert>
        );
    }

    return (
        <form
            onSubmit={handleSubmit}
            className="flex flex-wrap items-end gap-2 rounded-md border border-line bg-sunken p-3"
        >
            <SelectField
                label="Move to door"
                value={selectedId}
                onChange={(event) => setChosenId(event.target.value)}
                className="min-w-40"
            >
                {candidates.map((door) => (
                    <option key={door.id} value={door.id}>
                        {door.code}
                    </option>
                ))}
            </SelectField>
            <Button type="submit" isLoading={isPending}>
                Move
            </Button>
            <Button variant="ghost" disabled={isPending} onClick={onClose}>
                Cancel
            </Button>
        </form>
    );
}

function PalletsForm({ appointment, isPending, error, onSubmit, onClose }: PanelProps) {
    const [text, setText] = useState(String(appointment.palletCount));
    const [localError, setLocalError] = useState<string | undefined>(undefined);

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const value = Number(text.trim());

        if (!PALLET_PATTERN.test(text.trim()) || value < 1 || value > 99) {
            setLocalError('Enter a whole number from 1 to 99.');
            return;
        }

        setLocalError(undefined);
        onSubmit({ kind: 'pallets', palletCount: value });
    }

    return (
        <form
            noValidate
            onSubmit={handleSubmit}
            className="flex flex-wrap items-start gap-2 rounded-md border border-line bg-sunken p-3"
        >
            <TextField
                label="Pallet count"
                inputMode="numeric"
                value={text}
                onChange={(event) => setText(event.target.value)}
                error={localError ?? fieldError(error, 'palletCount')}
                hint="Lumper charges use the final count."
                className="w-40"
                inputClassName="tabular-nums"
            />
            <Button type="submit" className="mt-6.5" isLoading={isPending}>
                Save
            </Button>
            <Button variant="ghost" className="mt-6.5" disabled={isPending} onClick={onClose}>
                Cancel
            </Button>
        </form>
    );
}

function CancelDialog({ appointment, isPending, error, onSubmit, onClose }: PanelProps) {
    const [reason, setReason] = useState('');
    const [localError, setLocalError] = useState<string | undefined>(undefined);

    function confirm(): void {
        const problem = reasonError(reason, false);
        setLocalError(problem);

        if (problem === undefined) {
            const trimmed = reason.trim();
            onSubmit({ kind: 'cancel', reason: trimmed === '' ? null : trimmed });
        }
    }

    return (
        <Modal
            title="Cancel this appointment?"
            size="confirm"
            canDismiss={!isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={isPending} onClick={onClose}>
                        Keep appointment
                    </Button>
                    <Button variant="danger" isLoading={isPending} onClick={confirm}>
                        Cancel appointment
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-4">
                <p className="text-body text-ink-2">
                    Load <span className="font-mono text-ink-1">{appointment.loadReference}</span>{' '}
                    for {appointment.carrierName} frees door{' '}
                    <span className="font-mono text-ink-1">{appointment.doorCode}</span>. An
                    operator cancellation never charges the carrier.
                </p>
                <TextAreaField
                    label="Reason (optional)"
                    value={reason}
                    maxLength={200}
                    onChange={(event) => setReason(event.target.value)}
                    error={localError ?? fieldError(error, 'reason')}
                    hint="Saved in the appointment history."
                />
                <ActionErrorAlert error={error} timeZone={appointment.timezone} />
            </div>
        </Modal>
    );
}

function WaiveFeeDialog({ appointment, isPending, error, onSubmit, onClose }: PanelProps) {
    const [reason, setReason] = useState('');
    const [localError, setLocalError] = useState<string | undefined>(undefined);

    function confirm(): void {
        const problem = reasonError(reason, true);
        setLocalError(problem);

        if (problem === undefined) {
            onSubmit({ kind: 'waive-fee', reason: reason.trim() });
        }
    }

    return (
        <Modal
            title="Waive the fee?"
            size="confirm"
            canDismiss={!isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={isPending} onClick={onClose}>
                        Keep fee
                    </Button>
                    <Button isLoading={isPending} onClick={confirm}>
                        Waive fee
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-4">
                <p className="text-body text-ink-2">
                    The fee is reversed with an equal and opposite journal; the original entry stays
                    in the ledger. A fee can be waived only once.
                </p>
                <TextAreaField
                    label="Reason"
                    value={reason}
                    maxLength={200}
                    onChange={(event) => setReason(event.target.value)}
                    error={localError ?? fieldError(error, 'reason')}
                />
                <ActionErrorAlert error={error} timeZone={appointment.timezone} />
            </div>
        </Modal>
    );
}

/**
 * Yard steps for one appointment. Buttons follow the server's state machine and the caller's
 * role; the API still re-checks both, so a stale screen gets a 409 instead of a wrong write.
 */
export function AppointmentActions({ appointment, canRunYard, isAdmin }: AppointmentActionsProps) {
    const queryClient = useQueryClient();
    const eventsQuery = useAppointmentEvents(appointment.id);
    const [panel, setPanel] = useState<ActionPanel>('none');
    const [departure, setDeparture] = useState<Departure | null>(null);
    const [doneMessage, setDoneMessage] = useState<string | null>(null);

    const mutation = useMutation({
        mutationFn: (action: YardAction) => runYardAction(appointment.id, action),
        onSuccess: (result, action) => {
            refreshAfterChange(queryClient, result.appointment);
            setDeparture(result.departure);
            setDoneMessage(ACTION_DONE_MESSAGES[action.kind]);
            setPanel('none');
        },
        onError: (error) => {
            // A 409 means this screen was stale (another clerk acted first): reload the true state
            if (error instanceof ApiError && error.status === 409) {
                void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
            }
        },
    });

    if (!canRunYard) {
        return (
            <p className="text-body text-ink-2">
                Read only: platform admins can view appointments but not change them.
            </p>
        );
    }

    function openPanel(next: ActionPanel): void {
        mutation.reset();
        setDoneMessage(null);
        setPanel(next);
    }

    const status = appointment.status;
    const step = nextStepFor(status);
    const isOpen = isOpenStatus(status);
    const showCancel = isAdmin && canCancelStatus(status);
    const events = eventsQuery.data?.items ?? [];
    const isFeeWaived = events.some((event) => event.eventType === 'FEE_WAIVED');
    // Event details do not always carry the fee amount, so the API still answers "no fee" cases
    const showWaive = isAdmin && canWaiveFeeStatus(status) && !isFeeWaived;
    const isDialogPanel = panel === 'cancel' || panel === 'waive-fee';
    const isStepPending = mutation.isPending && mutation.variables?.kind === step;
    const panelProps: PanelProps = {
        appointment,
        isPending: mutation.isPending,
        error: mutation.error,
        onSubmit: (action) => mutation.mutate(action),
        onClose: () => openPanel('none'),
    };

    return (
        <section aria-label="Actions" className="flex flex-col gap-3">
            <h3 className="text-label font-semibold text-ink-3">Actions</h3>

            {doneMessage !== null && <FormAlert tone="success" title={doneMessage} />}
            {departure !== null && <DepartureSummary departure={departure} />}
            {!isDialogPanel && (
                <ActionErrorAlert error={mutation.error} timeZone={appointment.timezone} />
            )}

            <div className="flex flex-wrap gap-2">
                {step !== null && (
                    <Button
                        isLoading={isStepPending}
                        disabled={mutation.isPending && !isStepPending}
                        onClick={() => {
                            setDoneMessage(null);
                            mutation.mutate({ kind: step });
                        }}
                    >
                        {NEXT_STEP_LABELS[step]}
                    </Button>
                )}
                {isOpen && (
                    <Button
                        variant="secondary"
                        disabled={mutation.isPending}
                        onClick={() => openPanel('move')}
                    >
                        Move door
                    </Button>
                )}
                {isOpen && (
                    <Button
                        variant="secondary"
                        disabled={mutation.isPending}
                        onClick={() => openPanel('pallets')}
                    >
                        Update pallets
                    </Button>
                )}
                {showCancel && (
                    <Button
                        variant="secondary"
                        disabled={mutation.isPending}
                        onClick={() => openPanel('cancel')}
                    >
                        Cancel appointment
                    </Button>
                )}
                {showWaive && (
                    <Button
                        variant="secondary"
                        disabled={mutation.isPending}
                        onClick={() => openPanel('waive-fee')}
                    >
                        Waive fee
                    </Button>
                )}
            </div>

            {!isOpen && !showWaive && (
                <p className="text-meta text-ink-3">
                    This appointment is closed; no yard steps remain.
                </p>
            )}

            {panel === 'move' && <MoveDoorForm {...panelProps} />}
            {panel === 'pallets' && <PalletsForm {...panelProps} />}
            {panel === 'cancel' && <CancelDialog {...panelProps} />}
            {panel === 'waive-fee' && <WaiveFeeDialog {...panelProps} />}
        </section>
    );
}
