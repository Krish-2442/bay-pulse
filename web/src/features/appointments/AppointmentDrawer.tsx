import type { ReactNode } from 'react';

import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { DoorTypeChip } from '../../components/DoorTypeChip';
import { ApiErrorAlert } from '../../components/FormAlert';
import { Drawer } from '../../components/Modal';
import { StatusBadge } from '../../components/StatusBadge';
import { canRunYardActions, isOperatorAdmin } from '../auth/RouteGuards';
import { useSession } from '../auth/sessionStore';
import { GatePassButton } from '../money/GatePassButton';
import { formatLocalDay, formatLocalTime } from '../yard-board/facilityTime';
import { AppointmentActions } from './AppointmentActions';
import { useAppointment, useAppointmentEvents } from './appointmentQueries';
import type { Appointment } from './appointmentRules';
import { EventTimeline } from './EventTimeline';

interface AppointmentDrawerProps {
    appointmentId: string;
    onClose: () => void;
}

interface DetailRow {
    label: string;
    value: ReactNode;
}

function detailRowsFor(appointment: Appointment): DetailRow[] {
    const { startsAt, endsAt, timezone } = appointment;
    const slot = `${formatLocalTime(startsAt, timezone)}–${formatLocalTime(endsAt, timezone)}`;

    return [
        { label: 'Carrier', value: appointment.carrierName },
        { label: 'Facility', value: appointment.facilityName },
        { label: 'Door', value: <span className="font-mono">{appointment.doorCode}</span> },
        { label: 'Date', value: formatLocalDay(startsAt, timezone) },
        { label: 'Slot', value: <span className="tabular-nums">{slot}</span> },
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

function DrawerSkeleton() {
    return (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading appointment">
            {[0, 1, 2, 3, 4].map((row) => (
                <div key={row} className="skeleton h-5 rounded-sm" />
            ))}
        </div>
    );
}

export function HistorySection({ appointment }: { appointment: Appointment }) {
    const eventsQuery = useAppointmentEvents(appointment.id);

    let content: ReactNode;

    if (eventsQuery.isPending) {
        content = <DrawerSkeleton />;
    } else if (eventsQuery.isError) {
        content = (
            <div className="flex flex-col items-start gap-3">
                <ApiErrorAlert error={eventsQuery.error} />
                <Button variant="secondary" onClick={() => void eventsQuery.refetch()}>
                    Retry
                </Button>
            </div>
        );
    } else {
        content = <EventTimeline events={eventsQuery.data.items} timeZone={appointment.timezone} />;
    }

    return (
        <section aria-label="History" className="flex flex-col gap-3">
            <h3 className="text-label font-semibold text-ink-3">History (facility time)</h3>
            {content}
        </section>
    );
}

export function AppointmentDrawer({ appointmentId, onClose }: AppointmentDrawerProps) {
    const { user } = useSession();
    const detailQuery = useAppointment(appointmentId);
    const appointment = detailQuery.data;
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
                    {/* No Delayed here: the appointment payload carries no check-in time */}
                    <StatusBadge status={appointment.status} />
                    <DoorTypeChip doorType={appointment.doorType} />
                    {appointment.isWalkIn && <Badge tone="info">Walk-in</Badge>}
                </div>
                <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 text-body">
                    {detailRowsFor(appointment).map((row) => (
                        <div key={row.label} className="contents">
                            <dt className="text-ink-3">{row.label}</dt>
                            <dd className="col-span-2 min-w-0 text-ink-1">{row.value}</dd>
                        </div>
                    ))}
                </dl>
                {user !== null && (
                    <AppointmentActions
                        key={appointment.id}
                        appointment={appointment}
                        canRunYard={canRunYardActions(user)}
                        isAdmin={isOperatorAdmin(user)}
                    />
                )}
                {/* Gate clerks and operator admins only: the API refuses platform admins */}
                {user !== null && canRunYardActions(user) && (
                    <GatePassButton appointmentId={appointment.id} status={appointment.status} />
                )}
                <HistorySection appointment={appointment} />
            </div>
        );
    }

    return (
        <Drawer title={title} onClose={onClose}>
            {content}
        </Drawer>
    );
}
