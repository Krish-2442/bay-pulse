import {
    CalendarX,
    CircleCheck,
    CircleSlash,
    Clock,
    Forklift,
    TriangleExclamationPoint,
    Truck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import type { components } from '../lib/apiSchema';

export type AppointmentStatus = components['schemas']['BoardAppointment']['status'];

export interface StatusAppearance {
    label: string;
    Icon: LucideIcon;
    // Text, fill and border classes; the badge, tiles and queue rows all reuse them
    toneClasses: string;
}

interface StatusBadgeProps {
    status: AppointmentStatus;
    isDelayed?: boolean;
}

// Shape carries severity (circle routine, triangle caution), so every status keeps its icon
const STATUS_APPEARANCE: Record<AppointmentStatus, StatusAppearance> = {
    CONFIRMED: {
        label: 'Scheduled',
        Icon: Clock,
        toneClasses: 'text-scheduled bg-scheduled-subtle border-scheduled-line',
    },
    CHECKED_IN: {
        label: 'At Gate',
        Icon: Truck,
        toneClasses: 'text-at-gate bg-at-gate-subtle border-at-gate-line',
    },
    AT_DOOR: {
        label: 'At Dock',
        Icon: Forklift,
        toneClasses: 'text-at-dock bg-at-dock-subtle border-at-dock-line',
    },
    COMPLETED: {
        label: 'Completed',
        Icon: CircleCheck,
        toneClasses: 'text-completed bg-completed-subtle border-completed-line',
    },
    CANCELLED: {
        label: 'Cancelled',
        Icon: CircleSlash,
        toneClasses: 'text-cancelled bg-cancelled-subtle border-cancelled-line border-dashed',
    },
    // No-show reuses the Delayed (ochre) tokens with its own calendar icon; red stays for errors
    NO_SHOW: {
        label: 'No-show',
        Icon: CalendarX,
        toneClasses: 'text-delayed bg-delayed-subtle border-delayed-line',
    },
};

const DELAYED_APPEARANCE: StatusAppearance = {
    label: 'Delayed',
    Icon: TriangleExclamationPoint,
    toneClasses: 'text-delayed bg-delayed-subtle border-delayed-line',
};

// Delayed is derived (detention running), never stored, so callers pass it alongside the status
export function statusAppearance(status: AppointmentStatus, isDelayed = false): StatusAppearance {
    if (isDelayed) {
        return DELAYED_APPEARANCE;
    }

    return STATUS_APPEARANCE[status];
}

export function StatusBadge({ status, isDelayed = false }: StatusBadgeProps) {
    const { label, Icon, toneClasses } = statusAppearance(status, isDelayed);

    return (
        <span
            className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-label font-semibold ${toneClasses}`}
        >
            <Icon className="size-3.5" aria-hidden="true" />
            {label}
        </span>
    );
}
