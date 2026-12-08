import { CircleCheck, CircleExclamationPoint, Info, TriangleExclamationPoint } from 'lucide-react';
import type { ReactNode } from 'react';

import { ApiError } from '../lib/apiClient';

type AlertTone = 'info' | 'success' | 'warning' | 'danger';

interface FormAlertProps {
    tone: AlertTone;
    title?: string;
    children?: ReactNode;
    requestId?: string | null;
}

const TONE_CLASSES: Record<AlertTone, string> = {
    info: 'border-info-border bg-info-bg text-info-fg',
    success: 'border-success-border bg-success-bg text-success-fg',
    warning: 'border-warning-border bg-warning-bg text-warning-fg',
    danger: 'border-danger-border bg-danger-bg text-danger-fg',
};

const TONE_ICONS: Record<AlertTone, ReactNode> = {
    info: <Info className="mt-0.5 size-4 shrink-0" />,
    success: <CircleCheck className="mt-0.5 size-4 shrink-0" />,
    warning: <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" />,
    danger: <CircleExclamationPoint className="mt-0.5 size-4 shrink-0" />,
};

export function FormAlert({ tone, title, children, requestId = null }: FormAlertProps) {
    return (
        <div
            role={tone === 'danger' ? 'alert' : 'status'}
            className={`flex gap-2.5 rounded-md border px-3 py-2.5 text-sm ${TONE_CLASSES[tone]}`}
        >
            {TONE_ICONS[tone]}
            <div className="flex min-w-0 flex-col gap-0.5">
                {title !== undefined && <p className="font-semibold">{title}</p>}
                {children !== undefined && <div>{children}</div>}
                {requestId !== null && (
                    <p className="text-meta opacity-80">
                        Request ID <span className="font-mono break-all">{requestId}</span>
                    </p>
                )}
            </div>
        </div>
    );
}

interface ApiErrorAlertProps {
    error: unknown;
}

// Shows the backend envelope message plus its requestId, which support can match against API logs
export function ApiErrorAlert({ error }: ApiErrorAlertProps) {
    if (error === null || error === undefined) {
        return null;
    }

    if (!(error instanceof ApiError)) {
        return <FormAlert tone="danger" title="Something went wrong. Please try again." />;
    }

    const title =
        error.code === 'VALIDATION_FAILED' ? 'Please fix the highlighted fields.' : error.message;

    return <FormAlert tone="danger" title={title} requestId={error.requestId} />;
}
