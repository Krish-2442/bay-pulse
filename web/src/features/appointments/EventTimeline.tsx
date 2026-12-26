import { formatLocalDay, formatLocalTime } from '../yard-board/facilityTime';
import { EVENT_LABELS } from './appointmentRules';
import type { AppointmentEvent } from './appointmentRules';

interface EventTimelineProps {
    events: AppointmentEvent[];
    timeZone: string;
}

function readReason(details: AppointmentEvent['details']): string | null {
    const reason = details?.['reason'];
    return typeof reason === 'string' ? reason : null;
}

function actorLabel(event: AppointmentEvent): string {
    if (event.actorUserId !== null) {
        return `User ${event.actorUserId.slice(-8)}`;
    }

    // A null actor means no signed-in user acted, so the event type tells which system did
    switch (event.eventType) {
        case 'PAYMENT_CAPTURED':
            return 'Payment gateway';
        case 'NO_SHOW':
            return 'System timer';
        default:
            return 'System';
    }
}

export function EventTimeline({ events, timeZone }: EventTimelineProps) {
    if (events.length === 0) {
        return <p className="text-body text-ink-2">No history yet.</p>;
    }

    // The API lists events oldest first (id ASC); the timeline reads newest first
    const newestFirst = [...events].reverse();

    return (
        <ol className="space-y-4 border-l border-line pl-4">
            {newestFirst.map((event, index) => {
                const reason = readReason(event.details);
                const dotTone = index === 0 ? 'bg-accent' : 'bg-line-strong';

                return (
                    <li key={event.id} className="relative">
                        <span
                            aria-hidden="true"
                            className={`absolute top-1.5 -left-5 size-2 rounded-full ${dotTone}`}
                        />
                        <p className="text-body font-medium text-ink-1">
                            {EVENT_LABELS[event.eventType]}
                        </p>
                        <p className="text-meta text-ink-3 tabular-nums">
                            {formatLocalDay(event.occurredAt, timeZone)} ·{' '}
                            {formatLocalTime(event.occurredAt, timeZone)} · {actorLabel(event)}
                        </p>
                        {reason !== null && <p className="text-meta text-ink-2">{reason}</p>}
                    </li>
                );
            })}
        </ol>
    );
}
