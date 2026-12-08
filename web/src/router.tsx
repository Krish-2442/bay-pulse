import { createBrowserRouter } from 'react-router';

import { AcceptInvitationPage } from './features/auth/AcceptInvitationPage';
import { CheckEmailPage } from './features/auth/CheckEmailPage';
import { LoginPage } from './features/auth/LoginPage';
import { OnboardingPage } from './features/auth/OnboardingPage';
import { RegisterPage } from './features/auth/RegisterPage';
import { GuestOnlyRoute, OnboardingRoute, WorkspaceRoute } from './features/auth/RouteGuards';
import { SessionGate } from './features/auth/SessionGate';
import { SuspendedPage } from './features/auth/SuspendedPage';
import { VerifyEmailPage } from './features/auth/VerifyEmailPage';
import { AppShell } from './features/shell/AppShell';
import { RouteErrorPage } from './features/shell/RouteErrorPage';
import { WorkspaceHome } from './features/shell/WorkspaceHome';

export const router = createBrowserRouter([
    {
        path: '/',
        element: <SessionGate />,
        errorElement: <RouteErrorPage />,
        children: [
            {
                element: <GuestOnlyRoute />,
                children: [
                    { path: 'login', element: <LoginPage /> },
                    { path: 'register', element: <RegisterPage /> },
                    { path: 'check-email', element: <CheckEmailPage /> },
                ],
            },
            { path: 'verify-email', element: <VerifyEmailPage /> },
            { path: 'invitations/accept', element: <AcceptInvitationPage /> },
            { path: 'suspended', element: <SuspendedPage /> },
            {
                element: <OnboardingRoute />,
                children: [{ path: 'onboarding', element: <OnboardingPage /> }],
            },
            {
                element: <WorkspaceRoute />,
                children: [
                    {
                        element: <AppShell />,
                        children: [{ index: true, element: <WorkspaceHome /> }],
                    },
                ],
            },
            { path: '*', element: <RouteErrorPage /> },
        ],
    },
]);
