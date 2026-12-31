// Only same-app paths are accepted, so ?next= can never bounce a user to another site (open redirect)
export function safeNextPath(raw: string | null): string {
    if (raw === null || !raw.startsWith('/') || raw.startsWith('//')) {
        return '/';
    }

    if (
        raw.includes('\\') ||
        /[\u0000-\u001f\u007f]/.test(raw) ||
        /%[01][0-9a-f]|%7f|%5c/i.test(raw)
    ) {
        return '/';
    }

    const base = typeof window !== 'undefined' ? window.location.origin : 'https://baypulse.local';

    try {
        const url = new URL(raw, base);
        if (url.origin !== base || url.pathname.startsWith('//')) {
            return '/';
        }

        return url.pathname + url.search;
    } catch {
        return '/';
    }
}

export function loginPathWithNext(pathname: string, search: string): string {
    const target = `${pathname}${search}`;

    if (target === '/' || target === '') {
        return '/login';
    }

    return `/login?next=${encodeURIComponent(target)}`;
}
