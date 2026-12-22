import { RefreshCw, TriangleExclamationPoint } from 'lucide-react';
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

import { Button } from './Button';

interface AppErrorBoundaryProps {
    children: ReactNode;
}

interface AppErrorBoundaryState {
    hasError: boolean;
}

/**
 * Last line of defence above the providers and the router. Route errors already land on
 * RouteErrorPage; this catches everything else so a crash never leaves a blank page.
 * Sits outside the router and the theme provider, so it uses no router hooks; the pre-paint
 * script in index.html has already applied light or dark.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
    override state: AppErrorBoundaryState = { hasError: false };

    static getDerivedStateFromError(): AppErrorBoundaryState {
        return { hasError: true };
    }

    override componentDidCatch(error: Error, info: ErrorInfo): void {
        // Details stay in the console for debugging; the screen never shows a stack trace
        console.error('Unhandled UI error', error, info.componentStack);
    }

    override render(): ReactNode {
        if (!this.state.hasError) {
            return this.props.children;
        }

        return (
            <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 text-body text-ink-1">
                <div
                    role="alert"
                    className="flex w-full max-w-md flex-col gap-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
                >
                    <div className="flex gap-3">
                        <TriangleExclamationPoint
                            className="mt-0.5 size-5 shrink-0 text-delayed"
                            strokeWidth={1.75}
                            aria-hidden="true"
                        />
                        <div className="flex flex-col gap-1">
                            <h1 className="text-title font-semibold">Something went wrong</h1>
                            <p className="text-body text-ink-2">
                                BayPulse hit an unexpected error on this screen. Your data is safe
                                on the server; reloading the page usually fixes it.
                            </p>
                        </div>
                    </div>
                    <Button
                        className="self-start"
                        icon={<RefreshCw className="size-4" aria-hidden="true" />}
                        onClick={() => window.location.reload()}
                    >
                        Reload BayPulse
                    </Button>
                </div>
            </main>
        );
    }
}
