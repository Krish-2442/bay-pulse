import { MailCheck } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';

import { AuthLayout, LINK_CLASSES } from './AuthLayout';

export function CheckEmailPage() {
    const [searchParams] = useSearchParams();
    const email = searchParams.get('email');
    const isUnverifiedLogin = searchParams.get('reason') === 'unverified';
    const title = isUnverifiedLogin ? 'Verify your email first' : 'Check your inbox';
    const recipient = email === null ? 'your email address' : email;

    return (
        <AuthLayout title={title}>
            <div className="flex gap-3">
                <MailCheck className="mt-0.5 size-5 shrink-0 text-accent-ink" strokeWidth={1.75} />
                <div className="flex flex-col gap-2 text-body text-ink-2">
                    <p>
                        {isUnverifiedLogin ? 'Sign-in needs a verified email. ' : ''}
                        We sent a verification link to{' '}
                        <span className="font-medium break-all text-ink-1">{recipient}</span>. The
                        link works once and expires in 24 hours.
                    </p>
                    <p>
                        No email? Check spam, or{' '}
                        <Link to="/register" className={LINK_CLASSES}>
                            register again
                        </Link>{' '}
                        with the same address to receive a fresh link.
                    </p>
                </div>
            </div>
            <Link to="/login" className={`text-body ${LINK_CLASSES}`}>
                Back to sign in
            </Link>
        </AuthLayout>
    );
}
