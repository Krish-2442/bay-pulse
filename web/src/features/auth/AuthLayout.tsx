import type { ReactNode } from 'react';

import { BrandMark } from '../../components/BrandMark';
import { ThemeToggle } from '../../components/ThemeToggle';

interface AuthLayoutProps {
    title: string;
    description?: ReactNode;
    children: ReactNode;
    footer?: ReactNode;
}

export function AuthLayout({ title, description, children, footer }: AuthLayoutProps) {
    return (
        <div className="flex min-h-dvh flex-col bg-canvas text-body">
            <header className="flex items-center justify-between px-4 py-4 sm:px-6">
                <BrandMark />
                <ThemeToggle />
            </header>
            <main className="flex flex-1 justify-center px-4 pt-6 pb-16 sm:pt-14">
                <div className="w-full max-w-[420px]">
                    <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
                        <h1 className="text-page font-semibold">{title}</h1>
                        {description !== undefined && (
                            <p className="mt-1 text-body text-ink-2">{description}</p>
                        )}
                        <div className="mt-6 flex flex-col gap-4">{children}</div>
                    </div>
                    {footer !== undefined && (
                        <div className="mt-4 text-center text-body text-ink-2">{footer}</div>
                    )}
                </div>
            </main>
        </div>
    );
}

export function FormDivider({ label }: { label: string }) {
    return (
        <div className="flex items-center gap-3 text-meta text-ink-3">
            <span className="h-px flex-1 bg-line" />
            {label}
            <span className="h-px flex-1 bg-line" />
        </div>
    );
}

export const LINK_CLASSES = 'font-medium text-accent-ink underline-offset-4 hover:underline';
