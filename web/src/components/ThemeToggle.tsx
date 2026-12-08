import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import {
    applyThemePreference,
    readThemePreference,
    saveThemePreference,
    watchSystemTheme,
} from '../lib/theme';
import type { ThemePreference } from '../lib/theme';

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
    const [preference, setPreference] = useState<ThemePreference>(readThemePreference);

    useEffect(() => {
        if (preference !== 'system') {
            return undefined;
        }

        // Follow live OS changes only while the user has chosen "system"
        return watchSystemTheme(() => applyThemePreference('system'));
    }, [preference]);

    function choose(next: ThemePreference) {
        saveThemePreference(next);
        setPreference(next);
    }

    return (
        <div
            role="group"
            aria-label="Color theme"
            className="inline-flex items-center rounded-md border border-border bg-surface p-0.5"
        >
            {THEME_OPTIONS.map((option) => {
                const isSelected = option.value === preference;
                const stateClass = isSelected
                    ? 'bg-surface-2 text-fg'
                    : 'text-fg-subtle hover:text-fg';

                return (
                    <button
                        key={option.value}
                        type="button"
                        aria-label={option.label}
                        aria-pressed={isSelected}
                        title={option.label}
                        onClick={() => choose(option.value)}
                        className={`inline-flex size-7 items-center justify-center rounded ${stateClass}`}
                    >
                        {option.icon}
                    </button>
                );
            })}
        </div>
    );
}
