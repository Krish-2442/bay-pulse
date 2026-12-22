import {
    BookOpen,
    CalendarClock,
    CalendarPlus,
    ClipboardList,
    CreditCard,
    LayoutDashboard,
    Settings,
    ShieldCheck,
    Users,
    Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router';

import type { CurrentUser } from '../../lib/apiClient';
import {
    canManageTeam,
    canViewYardBoard,
    isCarrierDispatcher,
    isOperatorAdmin,
    isPlatformAdmin,
} from '../auth/RouteGuards';

interface NavItem {
    to: string;
    label: string;
    icon: LucideIcon;
}

interface MainNavProps {
    user: CurrentUser;
    // The mobile drawer closes itself when a link is chosen
    onNavigate?: () => void;
}

function navLinkClasses({ isActive }: { isActive: boolean }): string {
    const base = 'flex h-9 items-center gap-2 rounded-md px-2.5 text-body font-medium';
    return isActive
        ? `${base} bg-active text-ink-1`
        : `${base} text-ink-2 hover:bg-hover hover:text-ink-1`;
}

// Mirrors the route guards, so a link is only shown when its page will actually open
function navItemsFor(user: CurrentUser): NavItem[] {
    const items: NavItem[] = [{ to: '/', label: 'Overview', icon: LayoutDashboard }];

    if (canViewYardBoard(user)) {
        items.push({ to: '/yard-board', label: 'Live Yard Board', icon: CalendarClock });
        items.push({ to: '/appointments', label: 'Appointments', icon: ClipboardList });
        items.push({ to: '/settings/facilities', label: 'Facility settings', icon: Settings });
    }

    if (isOperatorAdmin(user)) {
        items.push({ to: '/ledger', label: 'Ledger & statements', icon: BookOpen });
    }

    if (isCarrierDispatcher(user)) {
        items.push({ to: '/carrier/book', label: 'Book a slot', icon: CalendarPlus });
        items.push({ to: '/carrier/appointments', label: 'My appointments', icon: ClipboardList });
        items.push({ to: '/carrier/money', label: 'Balances & payments', icon: Wallet });
    }

    if (canManageTeam(user)) {
        items.push({ to: '/settings/team', label: 'Team', icon: Users });
    }

    if (isOperatorAdmin(user)) {
        items.push({ to: '/settings/billing', label: 'Billing & plan', icon: CreditCard });
    }

    if (isPlatformAdmin(user)) {
        items.push({ to: '/admin/organizations', label: 'Organizations', icon: ShieldCheck });
    }

    return items;
}

export function MainNav({ user, onNavigate }: MainNavProps) {
    return (
        <nav aria-label="Main" className="flex flex-col gap-0.5">
            {navItemsFor(user).map((item) => {
                const Icon = item.icon;

                return (
                    <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.to === '/'}
                        className={navLinkClasses}
                        onClick={onNavigate}
                    >
                        <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        {item.label}
                    </NavLink>
                );
            })}
        </nav>
    );
}
