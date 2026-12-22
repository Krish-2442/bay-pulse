import { useMutation, useQuery } from '@tanstack/react-query';
import { LogOut, Menu, ShieldCheck, Truck, Warehouse } from 'lucide-react';
import { useState } from 'react';
import { Outlet } from 'react-router';

import { Badge } from '../../components/Badge';
import { BrandMark } from '../../components/BrandMark';
import { Button } from '../../components/Button';
import { DensityToggle } from '../../components/DensityToggle';
import { NavDrawer } from '../../components/Modal';
import { ThemeToggle } from '../../components/ThemeToggle';
import type { CurrentUser } from '../../lib/apiClient';
import { fetchCurrentUser, signOut, useSession } from '../auth/sessionStore';
import { ORGANIZATION_TYPE_LABELS, ROLE_LABELS } from './labels';
import { MainNav } from './MainNav';

function WorkspaceIdentity({ user }: { user: CurrentUser }) {
    const organization = user.organization;
    const roleLabel = user.role === null ? null : ROLE_LABELS[user.role];

    if (organization === null) {
        return (
            <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-body font-semibold">Platform administration</span>
                {roleLabel !== null && (
                    <span className="hidden sm:inline-flex">
                        <Badge tone="info" icon={<ShieldCheck className="size-3.5" />}>
                            {roleLabel}
                        </Badge>
                    </span>
                )}
            </div>
        );
    }

    const TypeIcon = organization.type === 'OPERATOR' ? Warehouse : Truck;

    return (
        <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-body font-semibold">{organization.name}</span>
            <span className="hidden items-center gap-2 sm:inline-flex">
                <Badge tone="neutral" icon={<TypeIcon className="size-3.5" />}>
                    {ORGANIZATION_TYPE_LABELS[organization.type]}
                </Badge>
                {roleLabel !== null && <Badge tone="info">{roleLabel}</Badge>}
            </span>
        </div>
    );
}

interface MobileMenuProps {
    user: CurrentUser;
    isSigningOut: boolean;
    onSignOut: () => void;
    onClose: () => void;
}

function MobileMenu({ user, isSigningOut, onSignOut, onClose }: MobileMenuProps) {
    return (
        <NavDrawer title="Menu" onClose={onClose}>
            <div className="flex h-full flex-col gap-6">
                <MainNav user={user} onNavigate={onClose} />
                <div className="mt-auto flex flex-col gap-3 border-t border-line pt-4">
                    <div className="flex min-w-0 flex-col">
                        <span className="truncate text-body font-medium">{user.displayName}</span>
                        <span className="truncate text-meta text-ink-3">{user.email}</span>
                    </div>
                    <DensityToggle />
                    <Button
                        variant="secondary"
                        className="self-start"
                        icon={<LogOut className="size-4" />}
                        isLoading={isSigningOut}
                        onClick={onSignOut}
                    >
                        Sign out
                    </Button>
                </div>
            </div>
        </NavDrawer>
    );
}

export function AppShell() {
    const { user } = useSession();
    const signOutMutation = useMutation({ mutationFn: signOut });
    const [isMenuOpen, setIsMenuOpen] = useState(false);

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
                <div className="p-2">
                    <MainNav user={user} />
                </div>
            </aside>
            <div className="flex min-w-0 flex-1 flex-col">
                <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-line bg-surface px-4 md:px-6">
                    <div className="flex min-w-0 items-center gap-2">
                        <Button
                            variant="ghost"
                            className="px-2 md:hidden"
                            aria-label="Open menu"
                            aria-expanded={isMenuOpen}
                            onClick={() => setIsMenuOpen(true)}
                            icon={<Menu className="size-5" aria-hidden="true" />}
                        />
                        <WorkspaceIdentity user={user} />
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                        <div className="hidden sm:block">
                            <DensityToggle />
                        </div>
                        <ThemeToggle />
                        <div className="hidden flex-col items-end lg:flex">
                            <span className="text-body font-medium">{user.displayName}</span>
                            <span className="text-meta text-ink-3">{user.email}</span>
                        </div>
                        <div className="hidden sm:block">
                            <Button
                                variant="secondary"
                                icon={<LogOut className="size-4" />}
                                isLoading={signOutMutation.isPending}
                                onClick={() => signOutMutation.mutate()}
                            >
                                Sign out
                            </Button>
                        </div>
                    </div>
                </header>
                <main className="min-w-0 flex-1 px-4 py-6 md:px-8">
                    <Outlet />
                </main>
            </div>

            {isMenuOpen && (
                <MobileMenu
                    user={user}
                    isSigningOut={signOutMutation.isPending}
                    onSignOut={() => signOutMutation.mutate()}
                    onClose={() => setIsMenuOpen(false)}
                />
            )}
        </div>
    );
}
