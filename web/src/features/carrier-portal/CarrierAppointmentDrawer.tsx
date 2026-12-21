import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CircleSlash } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { DoorTypeChip } from '../../components/DoorTypeChip';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { Drawer } from '../../components/Modal';
import { StatusBadge, statusAppearance } from '../../components/StatusBadge';
import { HistorySection } from '../appointments/AppointmentDrawer';
import { useAppointment } from '../appointments/appointmentQueries';
import type { Appointment } from '../appointments/appointmentRules';
import { formatLocalDay, formatLocalTime } from '../yard-board/facilityTime';
import { GatePassButton } from '../money/GatePassButton';
import { useNow } from '../yard-board/useNow';
import { isInsideLateCancelWindow, lateCancelOpensAt } from './bookingRules';
import type { FacilityPolicy } from './bookingRules';
import { CancelAppointmentDialog } from './CancelAppointmentDialog';
import { findCachedPolicy } from './carrierQueries';
import { RescheduleDialog } from './RescheduleDialog';

interface CarrierAppointmentDrawerProps {
    appointmentId: string;
    onClose: () => void;
}

interface DetailRow {
    label: string;
    value: ReactNode;
}

interface CarrierActionsProps {
    appointment: Appointment;
    policy: FacilityPolicy | null;
    nowMs: number;
    onReschedule: () => void;
    onCancel: () => void;
}

type OpenDialog = 'reschedule' | 'cancel' | null;

const NOW_TICK_MS = 30_000;

function detailRowsFor(appointment: Appointment): DetailRow[] {
    const { startsAt, endsAt, timezone } = appointment;
    const slot = `${formatLocalTime(startsAt, timezone)}–${formatLocalTime(endsAt, timezone)}`;

    return [
        { label: 'Facility', value: appointment.facilityName },
        { label: 'Date', value: formatLocalDay(startsAt, timezone) },
        { label: 'Slot (facility)', value: <span className="tabular-nums">{slot}</span> },
        { label: 'Door', value: <span className="font-mono">{appointment.doorCode}</span> },
        {
            label: 'Pallets',
            value: <span className="tabular-nums">{appointment.palletCount}</span>,
        },
        {
            label: 'Load reference',
            value: <span className="font-mono">{appointment.loadReference}</span>,
        },
        {
            label: 'Appointment ID',
            value: <span className="font-mono text-meta break-all">{appointment.id}</span>,
        },
    ];
}

// Carriers may move or cancel only a booking that is still Scheduled (the API's state machine)
function CarrierActions({
    appointment,
    policy,
    nowMs,
    onReschedule,
    onCancel,
}: CarrierActionsProps) {
    if (appointment.status !== 'CONFIRMED') {
        return (
            <p className="text-body text-ink-2">
                This appointment is {statusAppearance(appointment.status).label.toLowerCase()}, so
                it can no longer be changed.
            </p>
        );
    }

    const windowOpen =
        policy !== null &&
        isInsideLateCancelWindow(appointment.startsAt, policy.lateCancelWindowMinutes, nowMs);

    return (
        <section aria-label="Actions" className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
                <Button
                    variant="secondary"
                    disabled={windowOpen}
                    onClick={onReschedule}
                    icon={<CalendarClock className="size-4" aria-hidden="true" />}
                >
                    Reschedule
                </Button>
                <Button
                    variant="secondary"
                    onClick={onCancel}
                    icon={<CircleSlash className="size-4" aria-hidden="true" />}
                >
                    Cancel appointment
                </Button>
            </div>
            {windowOpen && policy !== null && (
                <p className="text-meta text-ink-3">
                    Rescheduling closed at{' '}
                    <span className="tabular-nums">
                        {formatLocalTime(
                            lateCancelOpensAt(appointment.startsAt, policy.lateCancelWindowMinutes),
                            appointment.timezone,
                        )}
                    </span>
                    , when the late-cancel window opened. Cancelling now costs the late-cancel fee.
                </p>
            )}
            {policy === null && (
                <p className="text-meta text-ink-3">
                    Look up this facility's booking code under Book a slot to see its exact fees and
                    cut-off times here.
                </p>
            )}
        </section>
    );
}

function DrawerSkeleton() {
    return (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading appointment">
            {[0, 1, 2, 3, 4].map((row) => (
                <div key={row} className="skeleton h-5 rounded-sm" />
            ))}
        </div>
    );
}

export function CarrierAppointmentDrawer({
    appointmentId,
    onClose,
}: CarrierAppointmentDrawerProps) {
    const queryClient = useQueryClient();
    const nowMs = useNow(NOW_TICK_MS);
    const detailQuery = useAppointment(appointmentId);
    const [openDialog, setOpenDialog] = useState<OpenDialog>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const appointment = detailQuery.data;
    // Read on every render: the drawer re-renders on each detail update, and a lookup made on
    // the booking page earlier in this session is already in the cache
    const policy =
        appointment === undefined ? null : findCachedPolicy(queryClient, appointment.facilityId);
    const title = appointment === undefined ? 'Appointment' : `Load ${appointment.loadReference}`;

    let content: ReactNode;

    if (detailQuery.isPending) {
        content = <DrawerSkeleton />;
    } else if (appointment === undefined) {
        content = (
            <div className="flex flex-col items-start gap-3">
                <ApiErrorAlert error={detailQuery.error} />
                <Button variant="secondary" onClick={() => void detailQuery.refetch()}>
                    Retry
                </Button>
            </div>
        );
    } else {
        content = (
            <div className="flex flex-col gap-6">
                <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={appointment.status} />
                    <DoorTypeChip doorType={appointment.doorType} />
                    {appointment.isWalkIn && <Badge tone="info">Walk-in</Badge>}
                </div>
                {notice !== null && <FormAlert tone="success" title={notice} />}
                <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 text-body">
                    {detailRowsFor(appointment).map((row) => (
                        <div key={row.label} className="contents">
                            <dt className="text-ink-3">{row.label}</dt>
                            <dd className="col-span-2 min-w-0 text-ink-1">{row.value}</dd>
                        </div>
                    ))}
                </dl>
                <CarrierActions
                    appointment={appointment}
                    policy={policy}
                    nowMs={nowMs}
                    onReschedule={() => setOpenDialog('reschedule')}
                    onCancel={() => setOpenDialog('cancel')}
                />
                <GatePassButton appointmentId={appointment.id} status={appointment.status} />
                <HistorySection appointment={appointment} />

                {openDialog === 'reschedule' && (
                    <RescheduleDialog
                        appointment={appointment}
                        policy={policy}
                        onClose={() => setOpenDialog(null)}
                        onRescheduled={() => {
                            setOpenDialog(null);
                            setNotice('Appointment rescheduled.');
                        }}
                    />
                )}
                {openDialog === 'cancel' && (
                    <CancelAppointmentDialog
                        appointment={appointment}
                        policy={policy}
                        onClose={() => setOpenDialog(null)}
                        onCancelled={() => {
                            setOpenDialog(null);
                            setNotice('Appointment cancelled.');
                        }}
                    />
                )}
            </div>
        );
    }

    return (
        <Drawer title={title} onClose={onClose}>
            {content}
        </Drawer>
    );
}
