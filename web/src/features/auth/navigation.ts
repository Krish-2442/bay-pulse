// Only same-app paths are accepted, so ?next= can never bounce a user to another site (open redirect)
export function safeNextPath(raw: string | null): string | null {
    if (raw === null || !raw.startsWith('/')) {
        return null;
    }

    if (raw.startsWith('//') || raw.startsWith('/\\')) {
        return null;
    }

    return raw;
}

export function loginPathWithNext(pathname: string, search: string): string {
    const target = `${pathname}${search}`;

    if (target === '/' || target === '') {
        return '/login';
    }

    return `/login?next=${encodeURIComponent(target)}`;
}
