import { CircleCheck, CircleSlash, Clock } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import type { PaymentStatus } from './moneyQueries';

interface PaymentAppearance {
    label: string;
    Icon: LucideIcon;
    toneClasses: string;
}

// Payment states reuse the appointment status tokens: open = Scheduled, paid = At Dock, lapsed = Cancelled
const PAYMENT_APPEARANCE: Record<PaymentStatus, PaymentAppearance> = {
    CREATED: {
        label: 'Open',
        Icon: Clock,
        toneClasses: 'text-scheduled bg-scheduled-subtle border-scheduled-line',
    },
    CAPTURED: {
        label: 'Captured',
        Icon: CircleCheck,
        toneClasses: 'text-at-dock bg-at-dock-subtle border-at-dock-line',
    },
    EXPIRED: {
        label: 'Expired',
        Icon: CircleSlash,
        toneClasses: 'text-cancelled bg-cancelled-subtle border-cancelled-line border-dashed',
    },
};

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
    const { label, Icon, toneClasses } = PAYMENT_APPEARANCE[status];

    return (
        <span
            className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-label font-semibold ${toneClasses}`}
        >
            <Icon className="size-3.5" aria-hidden="true" />
            {label}
        </span>
    );
}
