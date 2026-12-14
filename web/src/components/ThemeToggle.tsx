import { Monitor, Moon, Sun } from 'lucide-react';
import type { ReactNode } from 'react';

import { useTheme } from '../theme/ThemeProvider';
import type { ThemePreference } from '../theme/ThemeProvider';

interface ThemeOption {
    value: ThemePreference;
    label: string;
    icon: ReactNode;
}

const THEME_OPTIONS: ThemeOption[] = [
    { value: 'light', label: 'Light theme', icon: <Sun className="size-4" /> },
    { value: 'system', label: 'System theme', icon: <Monitor className="size-4" /> },
    { value: 'dark', label: 'Dark theme', icon: <Moon className="size-4" /> },
];

export function ThemeToggle() {
    const { theme, setTheme } = useTheme();

    return (
        <div
            role="group"
            aria-label="Color theme"
            className="inline-flex items-center rounded-md border border-line bg-surface p-0.5"
        >
            {THEME_OPTIONS.map((option) => {
                const isSelected = option.value === theme;
                const stateClass = isSelected
                    ? 'bg-active text-ink-1'
                    : 'text-ink-3 hover:bg-hover hover:text-ink-1';

                return (
                    <button
                        key={option.value}
                        type="button"
                        aria-label={option.label}
                        aria-pressed={isSelected}
                        title={option.label}
                        onClick={() => setTheme(option.value)}
                        className={`inline-flex size-7 items-center justify-center rounded-sm ${stateClass}`}
                    >
                        {option.icon}
                    </button>
                );
            })}
        </div>
    );
}
