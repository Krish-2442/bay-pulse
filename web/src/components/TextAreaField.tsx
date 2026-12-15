import { CircleExclamationPoint } from 'lucide-react';
import { useId } from 'react';
import type { TextareaHTMLAttributes } from 'react';

interface TextAreaFieldProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
    label: string;
    hint?: string;
    error?: string;
}

export function TextAreaField({
    label,
    hint,
    error,
    className = '',
    ...textareaProps
}: TextAreaFieldProps) {
    const textareaId = useId();
    const messageId = `${textareaId}-message`;
    const message = error ?? hint;
    const borderClass =
        error === undefined
            ? 'border-line-input hover:border-line-input-hover focus-visible:border-focus'
            : 'border-line-error';
    const messageClass = error === undefined ? 'text-ink-3' : 'text-error';

    return (
        <div className={`flex flex-col gap-1.5 ${className}`}>
            <label htmlFor={textareaId} className="text-body font-medium text-ink-1">
                {label}
            </label>
            <textarea
                id={textareaId}
                aria-invalid={error !== undefined}
                aria-describedby={message === undefined ? undefined : messageId}
                className={`min-h-24 rounded-md border bg-input px-3 py-2 text-body text-ink-1 placeholder:text-placeholder disabled:cursor-not-allowed disabled:bg-disabled disabled:text-ink-disabled ${borderClass}`}
                {...textareaProps}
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
