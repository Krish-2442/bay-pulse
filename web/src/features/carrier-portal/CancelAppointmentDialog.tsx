import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '../../components/Button';
import { FormAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { Money } from '../../components/Money';
import { TextAreaField } from '../../components/TextAreaField';
import { api } from '../../lib/apiClient';
import { ActionErrorAlert } from '../appointments/ActionErrorAlert';
import { appointmentKeys } from '../appointments/appointmentQueries';
import { reasonError } from '../appointments/appointmentRules';
import type { Appointment } from '../appointments/appointmentRules';
import { formatDuration, formatLocalDay, formatLocalTime } from '../yard-board/facilityTime';
import { useNow } from '../yard-board/useNow';
import { isInsideLateCancelWindow, lateCancelOpensAt } from './bookingRules';
import type { FacilityPolicy } from './bookingRules';
import { carrierKeys } from './carrierQueries';

interface CancelAppointmentDialogProps {
    appointment: Appointment;
    policy: FacilityPolicy | null;
    onClose: () => void;
    onCancelled: (appointment: Appointment) => void;
}

interface FeeNoticeProps {
    appointment: Appointment;
    policy: FacilityPolicy | null;
    nowMs: number;
}

const NOW_TICK_MS = 30_000;

/** What cancelling costs right now, stated before the carrier confirms. */
function FeeNotice({ appointment, policy, nowMs }: FeeNoticeProps) {
    if (policy === null) {
        return (
            <FormAlert tone="warning" title="A late-cancel fee may apply.">
                Cancelling inside this facility's late-cancel window charges your company its
                late-cancel fee. Look up the facility's booking code under Book a slot to see the
                exact fee and window.
            </FormAlert>
        );
    }

    if (policy.lateCancelFeePaise === 0) {
        return (
            <FormAlert tone="info" title="No fee for cancelling.">
                This facility charges no late-cancel fee.
            </FormAlert>
        );
    }

    const { timezone } = appointment;
    const opensAt = lateCancelOpensAt(appointment.startsAt, policy.lateCancelWindowMinutes);
    const windowLength = formatDuration(policy.lateCancelWindowMinutes);

    if (isInsideLateCancelWindow(appointment.startsAt, policy.lateCancelWindowMinutes, nowMs)) {
        return (
            <FormAlert tone="warning" title="Cancelling now costs a late-cancel fee.">
                The fee is <Money paise={policy.lateCancelFeePaise} />: the late-cancel window (
                {windowLength} before the start) opened at{' '}
                <span className="tabular-nums">{formatLocalTime(opensAt, timezone)}</span>.
            </FormAlert>
        );
    }

    return (
        <FormAlert tone="info" title="Free to cancel right now.">
            Free until{' '}
            <span className="tabular-nums">
                {formatLocalDay(opensAt, timezone)} · {formatLocalTime(opensAt, timezone)}
            </span>
            ; after that it costs <Money paise={policy.lateCancelFeePaise} />.
        </FormAlert>
    );
}

export function CancelAppointmentDialog({
    appointment,
    policy,
    onClose,
    onCancelled,
}: CancelAppointmentDialogProps) {
    const queryClient = useQueryClient();
    const nowMs = useNow(NOW_TICK_MS);
    const [reason, setReason] = useState('');
    const [reasonProblem, setReasonProblem] = useState<string | undefined>(undefined);

    const mutation = useMutation({
        mutationFn: (trimmedReason: string) =>
            api.post('/api/v1/appointments/{id}/cancel', {
                pathParams: { id: appointment.id },
                body: trimmedReason === '' ? {} : { reason: trimmedReason },
            }),
        onSuccess: (cancelled) => {
            queryClient.setQueryData(appointmentKeys.detail(cancelled.id), cancelled);
            void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
            void queryClient.invalidateQueries({
                queryKey: carrierKeys.availability(appointment.facilityId),
            });
            onCancelled(cancelled);
        },
    });

    function confirmCancel(): void {
        const problem = reasonError(reason, false);
        setReasonProblem(problem);

        if (problem === undefined) {
            mutation.mutate(reason.trim());
        }
    }

    return (
        <Modal
            title="Cancel this appointment?"
            size="confirm"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Keep appointment
                    </Button>
                    <Button variant="danger" isLoading={mutation.isPending} onClick={confirmCancel}>
                        Cancel appointment
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-4">
                <p className="text-body text-ink-2">
                    Load <span className="font-mono">{appointment.loadReference}</span> at{' '}
                    {appointment.facilityName},{' '}
                    <span className="tabular-nums">
                        {formatLocalDay(appointment.startsAt, appointment.timezone)} ·{' '}
                        {formatLocalTime(appointment.startsAt, appointment.timezone)}
                    </span>
                    . The door is released straight away.
                </p>

                <FeeNotice appointment={appointment} policy={policy} nowMs={nowMs} />

                <TextAreaField
                    label="Reason (optional)"
                    value={reason}
                    maxLength={200}
                    onChange={(event) => setReason(event.target.value)}
                    error={reasonProblem}
                />

                <p className="text-meta text-ink-3">
                    The cancellation itself returns no fee breakdown. Any fee is posted to your
                    account with this operator and shows in your balances.
                </p>

                <ActionErrorAlert error={mutation.error} timeZone={appointment.timezone} />
            </div>
        </Modal>
    );
}
