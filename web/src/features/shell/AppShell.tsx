import { useMutation, useQuery } from '@tanstack/react-query';
import { LayoutDashboard, LogOut, ShieldBan, Truck, Warehouse } from 'lucide-react';
import { NavLink, Outlet } from 'react-router';

import { Badge } from '../../components/Badge';
import { BrandMark } from '../../components/BrandMark';
import { Button } from '../../components/Button';
import { ThemeToggle } from '../../components/ThemeToggle';
import type { CurrentUser } from '../../lib/apiClient';
import { fetchCurrentUser, signOut, useSession } from '../auth/sessionStore';
import { ORGANIZATION_TYPE_LABELS, ROLE_LABELS } from './labels';

function navLinkClasses({ isActive }: { isActive: boolean }): string {
    const base = 'flex h-9 items-center gap-2 rounded-md px-2.5 text-sm font-medium';
    return isActive
        ? `${base} bg-surface-2 text-fg`
        : `${base} text-fg-muted hover:bg-surface-2 hover:text-fg`;
}

function WorkspaceIdentity({ user }: { user: CurrentUser }) {
    const organization = user.organization;
    const roleLabel = user.role === null ? null : ROLE_LABELS[user.role];

    if (organization === null) {
        return (
            <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-sm font-semibold">Platform administration</span>
                {roleLabel !== null && (
                    <Badge tone="warning" icon={<ShieldBan className="size-3.5" />}>
                        {roleLabel}
                    </Badge>
                )}
            </div>
        );
    }

    const TypeIcon = organization.type === 'OPERATOR' ? Warehouse : Truck;

    return (
        <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold">{organization.name}</span>
            <Badge tone="neutral" icon={<TypeIcon className="size-3.5" />}>
                {ORGANIZATION_TYPE_LABELS[organization.type]}
            </Badge>
            {roleLabel !== null && <Badge tone="active">{roleLabel}</Badge>}
        </div>
    );
}

export function AppShell() {
    const { user } = useSession();
    const signOutMutation = useMutation({ mutationFn: signOut });

    // Re-reads /me whenever the tab becomes visible again, so a suspension or role change
    // shows up on return instead of on the next reload
    useQuery({
        queryKey: ['me'],
        queryFn: fetchCurrentUser,
        initialData: user ?? undefined,
        staleTime: 0,
        refetchOnMount: false,
        refetchOnWindowFocus: true,
        enabled: user !== null,
    });

    // WorkspaceRoute only renders this shell for an authenticated user
    if (user === null) {
        return null;
    }

    return (
        <div className="flex min-h-dvh bg-canvas">
            <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-surface md:flex">
                <div className="flex h-14 items-center border-b border-border px-4">
                    <BrandMark />
                </div>
                <nav aria-label="Main" className="flex flex-col gap-0.5 p-2">
                    <NavLink to="/" end className={navLinkClasses}>
                        <LayoutDashboard className="size-4" strokeWidth={1.75} />
                        Overview
                    </NavLink>
                </nav>
            </aside>
            <div className="flex min-w-0 flex-1 flex-col">
                <header className="flex h-14 items-center justify-between gap-4 border-b border-border bg-surface px-4 md:px-6">
                    <WorkspaceIdentity user={user} />
                    <div className="flex shrink-0 items-center gap-3">
                        <ThemeToggle />
                        <div className="hidden flex-col items-end leading-tight lg:flex">
                            <span className="text-sm font-medium">{user.displayName}</span>
                            <span className="text-meta text-fg-subtle">{user.email}</span>
                        </div>
                        <Button
                            variant="secondary"
                            icon={<LogOut className="size-4" />}
                            isLoading={signOutMutation.isPending}
                            onClick={() => signOutMutation.mutate()}
                        >
                            Sign out
                        </Button>
                    </div>
                </header>
                <main className="flex-1 px-4 py-6 md:px-8">
                    <Outlet />
                </main>
            </div>
        </div>
    );
}
