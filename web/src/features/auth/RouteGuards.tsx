import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';

import type { CurrentUser, UserRole } from '../../lib/apiClient';
import { loginPathWithNext, safeNextPath } from './navigation';
import { needsOnboarding, useSession } from './sessionStore';

// Mirrors the board API's facility-staff check; platform admins get read-only access
const YARD_BOARD_ROLES: readonly UserRole[] = ['OPERATOR_ADMIN', 'GATE_CLERK', 'PLATFORM_ADMIN'];

export function canViewYardBoard(user: CurrentUser): boolean {
    return user.role !== null && YARD_BOARD_ROLES.includes(user.role);
}

// Check-in, door moves, pallets and walk-ins: gate work; platform admins only read
export function canRunYardActions(user: CurrentUser): boolean {
    return user.role === 'OPERATOR_ADMIN' || user.role === 'GATE_CLERK';
}

// Cancelling, waiving fees and editing facilities or doors: the API allows only operator admins
export function isOperatorAdmin(user: CurrentUser): boolean {
    return user.role === 'OPERATOR_ADMIN';
}

// Booking, rescheduling and the carrier's own history: the API allows only carrier dispatchers
export function isCarrierDispatcher(user: CurrentUser): boolean {
    return user.role === 'CARRIER_DISPATCHER';
}

// Invitations and member removal: the API allows the admin of an operator or carrier organization
export function canManageTeam(user: CurrentUser): boolean {
    return user.role === 'OPERATOR_ADMIN' || user.role === 'CARRIER_DISPATCHER';
}

export function isPlatformAdmin(user: CurrentUser): boolean {
    return user.role === 'PLATFORM_ADMIN';
}

// Login, register and check-email: a signed-in user is sent on, honoring ?next=
export function GuestOnlyRoute() {
    const session = useSession();
    const [searchParams] = useSearchParams();

    if (session.status === 'suspended') {
        return <Navigate to="/suspended" replace />;
    }

    if (session.status === 'authenticated') {
        const next = safeNextPath(searchParams.get('next'));
        return <Navigate to={next ?? '/'} replace />;
    }

    return <Outlet />;
}

// Signed in, but no organization yet (role is null until onboarding finishes)
export function OnboardingRoute() {
    const session = useSession();

    if (session.status === 'suspended') {
        return <Navigate to="/suspended" replace />;
    }

    if (session.status !== 'authenticated' || session.user === null) {
        return <Navigate to="/login" replace />;
    }

    if (!needsOnboarding(session.user)) {
        return <Navigate to="/" replace />;
    }

    return <Outlet />;
}

// The app shell: an active organization member, or a platform admin (who has no organization)
export function WorkspaceRoute() {
    const session = useSession();
    const location = useLocation();

    if (session.status === 'suspended') {
        return <Navigate to="/suspended" replace />;
    }

    if (session.status !== 'authenticated' || session.user === null) {
        return <Navigate to={loginPathWithNext(location.pathname, location.search)} replace />;
    }

    if (needsOnboarding(session.user)) {
        return <Navigate to="/onboarding" replace />;
    }

    return <Outlet />;
}

// Yard screens: carriers are sent back to the overview (the API answers them 403 anyway)
export function FacilityStaffRoute() {
    const { user } = useSession();

    if (user === null || !canViewYardBoard(user)) {
        return <Navigate to="/" replace />;
    }

    return <Outlet />;
}

// Money screens for operators: gate clerks and platform admins get 403 on balances and statements
export function OperatorAdminRoute() {
    const { user } = useSession();

    if (user === null || !isOperatorAdmin(user)) {
        return <Navigate to="/" replace />;
    }

    return <Outlet />;
}

// Team screen: gate clerks and platform admins get 403 on /team, so they never reach it
export function TeamAdminRoute() {
    const { user } = useSession();

    if (user === null || !canManageTeam(user)) {
        return <Navigate to="/" replace />;
    }

    return <Outlet />;
}

// Platform console: every other role gets 403 on the admin API
export function PlatformAdminRoute() {
    const { user } = useSession();

    if (user === null || !isPlatformAdmin(user)) {
        return <Navigate to="/" replace />;
    }

    return <Outlet />;
}

// Carrier screens: operator staff and platform admins are sent back to the overview
export function CarrierRoute() {
    const { user } = useSession();

    if (user === null || !isCarrierDispatcher(user)) {
        return <Navigate to="/" replace />;
    }

    return <Outlet />;
}
