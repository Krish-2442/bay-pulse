import { useMutation, useQuery } from '@tanstack/react-query';
import {
    BookOpen,
    CalendarClock,
    CalendarPlus,
    ClipboardList,
    LayoutDashboard,
    LogOut,
    Settings,
    ShieldCheck,
    Truck,
    Wallet,
    Warehouse,
} from 'lucide-react';
import { NavLink, Outlet } from 'react-router';

import { Badge } from '../../components/Badge';
import { BrandMark } from '../../components/BrandMark';
import { Button } from '../../components/Button';
import { DensityToggle } from '../../components/DensityToggle';
import { ThemeToggle } from '../../components/ThemeToggle';
import type { CurrentUser } from '../../lib/apiClient';
import { canViewYardBoard, isCarrierDispatcher, isOperatorAdmin } from '../auth/RouteGuards';
import { fetchCurrentUser, signOut, useSession } from '../auth/sessionStore';
import { ORGANIZATION_TYPE_LABELS, ROLE_LABELS } from './labels';

function navLinkClasses({ isActive }: { isActive: boolean }): string {
    const base = 'flex h-9 items-center gap-2 rounded-md px-2.5 text-body font-medium';
    return isActive
        ? `${base} bg-active text-ink-1`
        : `${base} text-ink-2 hover:bg-hover hover:text-ink-1`;
}

function WorkspaceIdentity({ user }: { user: CurrentUser }) {
    const organization = user.organization;
    const roleLabel = user.role === null ? null : ROLE_LABELS[user.role];

    if (organization === null) {
        return (
            <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-body font-semibold">Platform administration</span>
                {roleLabel !== null && (
                    <Badge tone="info" icon={<ShieldCheck className="size-3.5" />}>
                        {roleLabel}
                    </Badge>
                )}
            </div>
        );
    }

    const TypeIcon = organization.type === 'OPERATOR' ? Warehouse : Truck;

    return (
        <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-body font-semibold">{organization.name}</span>
            <Badge tone="neutral" icon={<TypeIcon className="size-3.5" />}>
                {ORGANIZATION_TYPE_LABELS[organization.type]}
            </Badge>
            {roleLabel !== null && <Badge tone="info">{roleLabel}</Badge>}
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
        <div className="flex min-h-dvh bg-canvas text-body">
            <aside className="hidden w-60 shrink-0 flex-col border-r border-line bg-surface md:flex">
                <div className="flex h-14 items-center border-b border-line px-4">
                    <BrandMark />
                </div>
                <nav aria-label="Main" className="flex flex-col gap-0.5 p-2">
                    <NavLink to="/" end className={navLinkClasses}>
                        <LayoutDashboard className="size-4" strokeWidth={1.75} />
                        Overview
                    </NavLink>
                    {canViewYardBoard(user) && (
                        <>
                            <NavLink to="/yard-board" className={navLinkClasses}>
                                <CalendarClock className="size-4" strokeWidth={1.75} />
                                Live Yard Board
                            </NavLink>
                            <NavLink to="/appointments" className={navLinkClasses}>
                                <ClipboardList className="size-4" strokeWidth={1.75} />
                                Appointments
                            </NavLink>
                            <NavLink to="/settings/facilities" className={navLinkClasses}>
                                <Settings className="size-4" strokeWidth={1.75} />
                                Facility settings
                            </NavLink>
                        </>
                    )}
                    {isOperatorAdmin(user) && (
                        <NavLink to="/ledger" className={navLinkClasses}>
                            <BookOpen className="size-4" strokeWidth={1.75} />
                            Ledger & statements
                        </NavLink>
                    )}
                    {isCarrierDispatcher(user) && (
                        <>
                            <NavLink to="/carrier/book" className={navLinkClasses}>
                                <CalendarPlus className="size-4" strokeWidth={1.75} />
                                Book a slot
                            </NavLink>
                            <NavLink to="/carrier/appointments" className={navLinkClasses}>
                                <ClipboardList className="size-4" strokeWidth={1.75} />
                                My appointments
                            </NavLink>
                            <NavLink to="/carrier/money" className={navLinkClasses}>
                                <Wallet className="size-4" strokeWidth={1.75} />
                                Balances & payments
                            </NavLink>
                        </>
                    )}
                </nav>
            </aside>
            <div className="flex min-w-0 flex-1 flex-col">
                <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-line bg-surface px-4 md:px-6">
                    <WorkspaceIdentity user={user} />
                    <div className="flex shrink-0 items-center gap-3">
                        <div className="hidden sm:block">
                            <DensityToggle />
                        </div>
                        <ThemeToggle />
                        <div className="hidden flex-col items-end lg:flex">
                            <span className="text-body font-medium">{user.displayName}</span>
                            <span className="text-meta text-ink-3">{user.email}</span>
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
