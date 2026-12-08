import { useId } from 'react';
import type { InputHTMLAttributes } from 'react';

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
    label: string;
    hint?: string;
    error?: string;
}

export function TextField({ label, hint, error, className = '', ...inputProps }: TextFieldProps) {
    const inputId = useId();
    const messageId = `${inputId}-message`;
    const message = error ?? hint;
    const borderClass = error === undefined ? 'border-border-input' : 'border-danger-fg';

    return (
        <div className={`flex flex-col gap-1.5 ${className}`}>
            <label htmlFor={inputId} className="text-sm font-medium text-fg">
                {label}
            </label>
            <input
                id={inputId}
                aria-invalid={error !== undefined}
                aria-describedby={message === undefined ? undefined : messageId}
                className={`h-10 rounded-md border bg-surface px-3 text-base text-fg placeholder:text-fg-subtle ${borderClass}`}
                {...inputProps}
            />
            {message !== undefined && (
                <p
                    id={messageId}
                    className={`text-meta ${error === undefined ? 'text-fg-subtle' : 'text-danger-fg'}`}
                >
                    {message}
                </p>
            )}
        </div>
    );
}
