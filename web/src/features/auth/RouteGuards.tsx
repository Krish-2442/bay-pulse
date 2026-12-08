import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';

import { loginPathWithNext, safeNextPath } from './navigation';
import { needsOnboarding, useSession } from './sessionStore';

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
