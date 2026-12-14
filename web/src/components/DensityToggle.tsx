import { useTheme } from '../theme/ThemeProvider';
import type { Density } from '../theme/ThemeProvider';

interface DensityOption {
    value: Density;
    label: string;
}

const DENSITY_OPTIONS: DensityOption[] = [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'compact', label: 'Compact' },
];

// Writes data-density on <html>, so every h-row / px-cell / table-stretch element follows at once
export function DensityToggle() {
    const { density, setDensity } = useTheme();

    return (
        <div
            role="group"
            aria-label="Row density"
            className="inline-flex items-center rounded-md border border-line bg-surface p-0.5"
        >
            {DENSITY_OPTIONS.map((option) => {
                const isSelected = option.value === density;
                const stateClass = isSelected
                    ? 'bg-active font-medium text-ink-1'
                    : 'text-ink-3 hover:bg-hover hover:text-ink-1';

                return (
                    <button
                        key={option.value}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setDensity(option.value)}
                        className={`h-7 rounded-sm px-2.5 text-meta ${stateClass}`}
                    >
                        {option.label}
                    </button>
                );
            })}
        </div>
    );
}
