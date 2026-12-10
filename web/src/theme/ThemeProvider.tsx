import {
    createContext,
    use,
    useCallback,
    useEffect,
    useMemo,
    useState,
    useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type Density = 'comfortable' | 'compact';

// Same keys and resolution rule as the pre-paint script in index.html, which runs before React loads
export const THEME_STORAGE_KEY = 'bp:theme';
export const DENSITY_STORAGE_KEY = 'bp:density';

const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';
const THEMES: readonly ThemePreference[] = ['system', 'light', 'dark'];
const DENSITIES: readonly Density[] = ['comfortable', 'compact'];

interface ThemeContextValue {
    theme: ThemePreference;
    // What is on screen: "system" already resolved through the OS setting
    resolvedTheme: ResolvedTheme;
    setTheme: (theme: ThemePreference) => void;
    density: Density;
    setDensity: (density: Density) => void;
}

interface ThemeProviderProps {
    children: ReactNode;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

let colorProbe: CanvasRenderingContext2D | null = null;

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
    try {
        const stored = window.localStorage.getItem(key);
        const match = allowed.find((option) => option === stored);

        return match ?? fallback;
    } catch {
        // Storage can be blocked (private mode, browser policy); the default still renders
        return fallback;
    }
}

function writeStored(key: string, value: string): void {
    try {
        window.localStorage.setItem(key, value);
    } catch {
        // The choice still applies until this page reloads
    }
}

function subscribeSystemTheme(onChange: () => void): () => void {
    const media = window.matchMedia(DARK_MEDIA_QUERY);
    media.addEventListener('change', onChange);

    return () => {
        media.removeEventListener('change', onChange);
    };
}

function getSystemTheme(): ResolvedTheme {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? 'dark' : 'light';
}

// Computed styles keep OKLCH colours as OKLCH, which some browser-chrome parsers reject,
// so one canvas pixel converts the colour to sRGB hex
function toSrgbHex(color: string): string | null {
    if (colorProbe === null) {
        const canvas = document.createElement('canvas');
        colorProbe = canvas.getContext('2d', { willReadFrequently: true });
    }

    if (colorProbe === null) {
        return null;
    }

    colorProbe.clearRect(0, 0, 1, 1);
    // fillStyle ignores an unparsable colour, so reset it rather than keep the previous one
    colorProbe.fillStyle = 'black';
    colorProbe.fillStyle = color;
    colorProbe.fillRect(0, 0, 1, 1);

    const [red = 0, green = 0, blue = 0] = colorProbe.getImageData(0, 0, 1, 1).data;
    const channels = [red, green, blue].map((channel) => channel.toString(16).padStart(2, '0'));

    return `#${channels.join('')}`;
}

// Both media-scoped theme-color metas take the live canvas colour, so the browser chrome follows a
// manual theme choice over the OS setting and never drifts from tokens.css
function syncThemeColorMeta(root: HTMLElement): void {
    const hex = toSrgbHex(getComputedStyle(root).backgroundColor);

    if (hex === null) {
        return;
    }

    const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');

    for (const meta of metas) {
        meta.content = hex;
    }
}

function applyResolvedTheme(resolved: ResolvedTheme): void {
    const root = document.documentElement;
    const isDark = resolved === 'dark';

    if (root.classList.contains('dark') !== isDark) {
        // .theme-switching disables transitions for one frame, so a flip snaps instead of fading
        root.classList.add('theme-switching');
        root.classList.toggle('dark', isDark);
        root.style.colorScheme = resolved;
        // Reading a computed style flushes the new colours while transitions are still off
        void getComputedStyle(root).getPropertyValue('color');
        requestAnimationFrame(() => {
            root.classList.remove('theme-switching');
        });
    } else {
        root.style.colorScheme = resolved;
    }

    syncThemeColorMeta(root);
}

export function ThemeProvider({ children }: ThemeProviderProps) {
    const [theme, setThemeState] = useState<ThemePreference>(() =>
        readStored(THEME_STORAGE_KEY, THEMES, 'system'),
    );
    const [density, setDensityState] = useState<Density>(() =>
        readStored(DENSITY_STORAGE_KEY, DENSITIES, 'comfortable'),
    );
    const systemTheme = useSyncExternalStore(subscribeSystemTheme, getSystemTheme);
    const resolvedTheme: ResolvedTheme = theme === 'system' ? systemTheme : theme;

    useEffect(() => {
        applyResolvedTheme(resolvedTheme);
    }, [resolvedTheme]);

    useEffect(() => {
        document.documentElement.dataset.density = density;
    }, [density]);

    // Another tab saved a new choice: follow it, so every open tab shows the same theme and density
    useEffect(() => {
        function handleStorage(event: StorageEvent) {
            if (event.key === THEME_STORAGE_KEY) {
                setThemeState(readStored(THEME_STORAGE_KEY, THEMES, 'system'));
            }

            if (event.key === DENSITY_STORAGE_KEY) {
                setDensityState(readStored(DENSITY_STORAGE_KEY, DENSITIES, 'comfortable'));
            }
        }

        window.addEventListener('storage', handleStorage);

        return () => {
            window.removeEventListener('storage', handleStorage);
        };
    }, []);

    const setTheme = useCallback((next: ThemePreference) => {
        setThemeState(next);
        writeStored(THEME_STORAGE_KEY, next);
    }, []);

    const setDensity = useCallback((next: Density) => {
        setDensityState(next);
        writeStored(DENSITY_STORAGE_KEY, next);
    }, []);

    const value = useMemo<ThemeContextValue>(
        () => ({ theme, resolvedTheme, setTheme, density, setDensity }),
        [theme, resolvedTheme, setTheme, density, setDensity],
    );

    return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): ThemeContextValue {
    const context = use(ThemeContext);

    if (context === null) {
        throw new Error('useTheme() must be used inside <ThemeProvider>');
    }

    return context;
}
