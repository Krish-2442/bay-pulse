const INR = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

/**
 * Integer paise → "₹1,500.00". Money stays an integer everywhere else; dividing by 100 happens
 * only here, for display, and the formatter rounds to two places, so no value is ever stored rounded.
 */
export function formatInr(paise: number): string {
    // A true minus sign (U+2212) instead of the hyphen Intl prints, so credits read clearly
    return INR.format(paise / 100).replace('-', '−');
}

interface MoneyProps {
    paise: number;
    className?: string;
}

export function Money({ paise, className = '' }: MoneyProps) {
    // A negative amount is a carrier credit: leaf tone, and the minus sign stays visible
    const toneClass = paise < 0 ? 'text-at-dock' : '';

    return <span className={`tabular-nums ${toneClass} ${className}`}>{formatInr(paise)}</span>;
}
