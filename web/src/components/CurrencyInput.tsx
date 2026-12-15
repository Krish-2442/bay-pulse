import { CircleExclamationPoint } from 'lucide-react';
import { useId } from 'react';

// Up to 7 rupee digits keeps the paise value inside PostgreSQL INTEGER; at most 2 paise digits
const RUPEE_PATTERN = /^(\d{1,7})(?:\.(\d{0,2}))?$/;

/**
 * "1500.5" → 150050. Splits the text on the decimal point and adds whole numbers, so there is
 * never a parseFloat(x) * 100 step that could turn 1500.10 into 150009.99999.
 */
export function rupeeTextToPaise(text: string): number | null {
    const match = RUPEE_PATTERN.exec(text.trim());

    if (match === null) {
        return null;
    }

    const rupees = Number(match[1] ?? '0');
    const paiseDigits = (match[2] ?? '').padEnd(2, '0');

    return rupees * 100 + Number(paiseDigits);
}

/** 150050 → "1500.50" for an editable field (no grouping commas, which would not parse back). */
export function paiseToRupeeText(paise: number): string {
    const rupees = Math.floor(paise / 100);
    const rest = String(paise % 100).padStart(2, '0');

    return `${rupees}.${rest}`;
}

interface CurrencyInputProps {
    label: string;
    value: string;
    onChange: (value: string) => void;
    hint?: string;
    error?: string;
    disabled?: boolean;
}

export function CurrencyInput({
    label,
    value,
    onChange,
    hint,
    error,
    disabled,
}: CurrencyInputProps) {
    const inputId = useId();
    const messageId = `${inputId}-message`;
    const message = error ?? hint;
    const borderClass =
        error === undefined
            ? 'border-line-input hover:border-line-input-hover focus-visible:border-focus'
            : 'border-line-error';
    const messageClass = error === undefined ? 'text-ink-3' : 'text-error';

    return (
        <div className="flex flex-col gap-1.5">
            <label htmlFor={inputId} className="text-body font-medium text-ink-1">
                {label}
            </label>
            <div className="relative">
                <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-body text-ink-3"
                >
                    ₹
                </span>
                <input
                    id={inputId}
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={value}
                    disabled={disabled}
                    onChange={(event) => onChange(event.target.value)}
                    aria-invalid={error !== undefined}
                    aria-describedby={message === undefined ? undefined : messageId}
                    className={`h-9 w-full rounded-md border bg-input pr-3 pl-7 text-body text-ink-1 tabular-nums disabled:cursor-not-allowed disabled:bg-disabled disabled:text-ink-disabled ${borderClass}`}
                />
            </div>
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
