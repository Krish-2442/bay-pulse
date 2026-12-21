// Groups whole rupees the Indian way (1,23,456); it only ever sees an integer
const RUPEE_GROUPS = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/**
 * Integer paise → "₹1,500.00". The rupee and paise parts are split with integer maths, so an
 * amount never passes through a decimal value that could round.
 */
export function formatInr(paise: number): string {
    // A true minus sign (U+2212) instead of a hyphen, so credits read clearly
    const sign = paise < 0 ? '−' : '';
    const absolute = Math.abs(paise);
    const rupees = Math.floor(absolute / 100);
    const remainder = absolute % 100;

    return `${sign}₹${RUPEE_GROUPS.format(rupees)}.${String(remainder).padStart(2, '0')}`;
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
