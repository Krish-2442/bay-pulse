import { LoaderCircle } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    isLoading?: boolean;
    icon?: ReactNode;
}

const BASE_CLASSES =
    'inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 text-body ' +
    'transition-colors duration-150 ease-out aria-busy:cursor-wait';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
    primary: 'bg-accent enabled:hover:bg-accent-hover text-on-accent font-semibold shadow-xs',
    secondary:
        'border border-line-input bg-surface font-medium text-ink-1 enabled:hover:border-line-input-hover enabled:hover:bg-hover',
    ghost: 'font-medium text-ink-2 enabled:hover:bg-hover enabled:hover:text-ink-1',
    danger: 'bg-danger enabled:hover:bg-danger-hover text-on-danger font-semibold shadow-xs',
};

// disabled: outranks the base colours; enabled: keeps hover off pending and disabled buttons
const DISABLED_CLASSES =
    'disabled:cursor-not-allowed disabled:bg-disabled disabled:text-ink-disabled disabled:shadow-none';

export function Button({
    variant = 'primary',
    isLoading = false,
    icon,
    className = '',
    disabled,
    type = 'button',
    children,
    ...rest
}: ButtonProps) {
    const leadingIcon = isLoading ? (
        <LoaderCircle className="size-4 motion-safe:animate-spin" />
    ) : (
        icon
    );
    // A pending button keeps its colours, so a submit never flashes; only `disabled` greys it out
    const disabledClasses = disabled === true ? DISABLED_CLASSES : '';

    return (
        <button
            type={type}
            disabled={disabled === true || isLoading}
            aria-busy={isLoading}
            className={`${BASE_CLASSES} ${VARIANT_CLASSES[variant]} ${disabledClasses} ${className}`}
            {...rest}
        >
            {leadingIcon}
            {children}
        </button>
    );
}
