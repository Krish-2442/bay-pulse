import { CircleExclamationPoint } from 'lucide-react';
import { useId } from 'react';
import type { ReactNode, SelectHTMLAttributes } from 'react';

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
    label: string;
    hint?: string;
    error?: string;
    children: ReactNode;
}

// Same surface, border and in-place focus as TextField, so native selects match every other input
export function SelectField({
    label,
    hint,
    error,
    className = '',
    children,
    ...selectProps
}: SelectFieldProps) {
    const selectId = useId();
    const messageId = `${selectId}-message`;
    const message = error ?? hint;
    const borderClass =
        error === undefined
            ? 'border-line-input hover:border-line-input-hover focus-visible:border-focus'
            : 'border-line-error';
    const messageClass = error === undefined ? 'text-ink-3' : 'text-error';

    return (
        <div className={`flex flex-col gap-1.5 ${className}`}>
            <label htmlFor={selectId} className="text-body font-medium text-ink-1">
                {label}
            </label>
            <select
                id={selectId}
                aria-invalid={error !== undefined}
                aria-describedby={message === undefined ? undefined : messageId}
                className={`h-9 rounded-md border bg-input px-3 text-body text-ink-1 disabled:cursor-not-allowed disabled:bg-disabled disabled:text-ink-disabled ${borderClass}`}
                {...selectProps}
            >
                {children}
            </select>
            {message !== undefined && (
                <p id={messageId} className={`flex gap-1 text-meta ${messageClass}`}>
                    {error !== undefined && (
                        <CircleExclamationPoint className="mt-0.5 size-3.5 shrink-0" />
                    )}
                    {message}
                </p>
            )}
        </div>
    );
}
