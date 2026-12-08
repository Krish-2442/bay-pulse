import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'info' | 'active' | 'success' | 'warning' | 'danger';

interface BadgeProps {
    tone: BadgeTone;
    icon?: ReactNode;
    children: ReactNode;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
    neutral: 'border-neutral-border bg-neutral-bg text-neutral-fg',
    info: 'border-info-border bg-info-bg text-info-fg',
    active: 'border-active-border bg-active-bg text-active-fg',
    success: 'border-success-border bg-success-bg text-success-fg',
    warning: 'border-warning-border bg-warning-bg text-warning-fg',
    danger: 'border-danger-border bg-danger-bg text-danger-fg',
};

// Always icon + text: status is never communicated by color alone
export function Badge({ tone, icon, children }: BadgeProps) {
    const className = `inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium ${TONE_CLASSES[tone]}`;

    return (
        <span className={className}>
            {icon}
            {children}
        </span>
    );
}
