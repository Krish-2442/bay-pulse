import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

interface BadgeProps {
    tone: BadgeTone;
    icon?: ReactNode;
    children: ReactNode;
}

// Tones reuse the status tokens, so no one-off hue enters the UI; red stays reserved for errors
const TONE_CLASSES: Record<BadgeTone, string> = {
    neutral: 'border-completed-line bg-completed-subtle text-completed',
    info: 'border-scheduled-line bg-scheduled-subtle text-scheduled',
    success: 'border-at-dock-line bg-at-dock-subtle text-at-dock',
    warning: 'border-delayed-line bg-delayed-subtle text-delayed',
    danger: 'border-suspended-line bg-suspended-subtle text-suspended',
};

// Always icon + text: status is never communicated by color alone
export function Badge({ tone, icon, children }: BadgeProps) {
    const className = `inline-flex h-6 items-center gap-1 rounded-full border px-2 text-label font-semibold ${TONE_CLASSES[tone]}`;

    return (
        <span className={className}>
            {icon}
            {children}
        </span>
    );
}
