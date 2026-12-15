import { CircleExclamationPoint } from 'lucide-react';
import { useId } from 'react';
import type { InputHTMLAttributes } from 'react';

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
    label: string;
    hint?: string;
    error?: string;
    // Extra classes for the <input> itself, e.g. font-mono for door codes and load references
    inputClassName?: string;
}

export function TextField({
    label,
    hint,
    error,
    className = '',
    inputClassName = '',
    ...inputProps
}: TextFieldProps) {
    const inputId = useId();
    const messageId = `${inputId}-message`;
    const message = error ?? hint;
    const borderClass =
        error === undefined
            ? 'border-line-input hover:border-line-input-hover focus-visible:border-focus'
            : 'border-line-error';
    const messageClass = error === undefined ? 'text-ink-3' : 'text-error';

    return (
        <div className={`flex flex-col gap-1.5 ${className}`}>
            <label htmlFor={inputId} className="text-body font-medium text-ink-1">
                {label}
            </label>
            <input
                id={inputId}
                aria-invalid={error !== undefined}
                aria-describedby={message === undefined ? undefined : messageId}
                className={`h-9 rounded-md border bg-input px-3 text-body text-ink-1 placeholder:text-placeholder disabled:cursor-not-allowed disabled:bg-disabled disabled:text-ink-disabled ${borderClass} ${inputClassName}`}
                {...inputProps}
            />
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
