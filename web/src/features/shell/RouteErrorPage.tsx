import { isRouteErrorResponse, Link, useRouteError } from 'react-router';

import { AuthLayout, LINK_CLASSES } from '../auth/AuthLayout';

// Serves both the catch-all "*" route (no error) and the root errorElement (a thrown render or loader error)
export function RouteErrorPage() {
    const error = useRouteError();
    const isNotFound = error === undefined || (isRouteErrorResponse(error) && error.status === 404);

    if (isNotFound) {
        return (
            <AuthLayout
                title="Page not found"
                description="This address does not exist in BayPulse."
            >
                <Link to="/" className={`text-body ${LINK_CLASSES}`}>
                    Go to BayPulse
                </Link>
            </AuthLayout>
        );
    }

    return (
        <AuthLayout title="Something went wrong" description="Reload the page to try again.">
            <Link to="/" reloadDocument className={`text-body ${LINK_CLASSES}`}>
                Reload BayPulse
            </Link>
        </AuthLayout>
    );
}
