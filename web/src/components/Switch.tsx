interface SwitchProps {
    checked: boolean;
    label: string;
    // Read by screen readers instead of the short visible label when rows repeat it ("Door D01 active")
    accessibleLabel?: string;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
}

export function Switch({
    checked,
    label,
    accessibleLabel,
    disabled = false,
    onChange,
}: SwitchProps) {
    const trackClasses = checked ? 'border-transparent bg-accent' : 'border-line-input bg-sunken';
    // 36 px track - 2 px border - 4 px padding - 16 px thumb leaves 14 px of travel (translate-x-3.5)
    const thumbClasses = checked ? 'translate-x-3.5 bg-on-accent' : 'translate-x-0 bg-ink-3';

    return (
        <label className="inline-flex items-center gap-2 text-body text-ink-1">
            <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={accessibleLabel}
                disabled={disabled}
                onClick={() => onChange(!checked)}
                className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 disabled:cursor-not-allowed disabled:opacity-60 ${trackClasses}`}
            >
                <span
                    aria-hidden="true"
                    className={`size-4 rounded-full shadow-xs transition-transform ${thumbClasses}`}
                />
            </button>
            {label}
        </label>
    );
}
