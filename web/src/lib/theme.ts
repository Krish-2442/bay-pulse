export type ThemePreference = 'light' | 'dark' | 'system';

// Same key and rules as the pre-paint script in index.html, which applies the theme before React loads
const STORAGE_KEY = 'theme';
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

export function readThemePreference(): ThemePreference {
    try {
        const stored = window.localStorage.getItem(STORAGE_KEY);

        if (stored === 'light' || stored === 'dark' || stored === 'system') {
            return stored;
        }
    } catch {
        // Storage can be blocked (privacy mode); fall back to the OS setting
    }

    return 'system';
}

export function applyThemePreference(preference: ThemePreference): void {
    const prefersDark = window.matchMedia(DARK_MEDIA_QUERY).matches;
    const isDark = preference === 'dark' || (preference === 'system' && prefersDark);
    const root = document.documentElement;

    root.classList.toggle('dark', isDark);
    root.style.colorScheme = isDark ? 'dark' : 'light';
}

export function saveThemePreference(preference: ThemePreference): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, preference);
    } catch {
        // The choice still applies to this page view
    }

    applyThemePreference(preference);
}

export function watchSystemTheme(onChange: () => void): () => void {
    const media = window.matchMedia(DARK_MEDIA_QUERY);
    media.addEventListener('change', onChange);

    return () => {
        media.removeEventListener('change', onChange);
    };
}
