import { LoaderCircle } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'ghost';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    isLoading?: boolean;
    icon?: ReactNode;
}

const BASE_CLASSES =
    'inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 text-sm font-medium ' +
    'transition-colors duration-150 ease-out disabled:cursor-not-allowed disabled:opacity-60';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
    primary: 'bg-primary text-on-primary hover:bg-primary-hover',
    secondary: 'border border-border-input bg-surface text-fg hover:bg-surface-2',
    ghost: 'text-fg-muted hover:bg-surface-2 hover:text-fg',
};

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
    const leadingIcon = isLoading ? <LoaderCircle className="size-4 animate-spin" /> : icon;

    return (
        <button
            type={type}
            disabled={disabled === true || isLoading}
            aria-busy={isLoading}
            className={`${BASE_CLASSES} ${VARIANT_CLASSES[variant]} ${className}`}
            {...rest}
        >
            {leadingIcon}
            {children}
        </button>
    );
}
