import { useState } from 'react';
import type { ReactNode } from 'react';

import { Button } from '../../components/Button';
import { ApiErrorAlert } from '../../components/FormAlert';
import type { CheckoutPhase } from '../money/CheckoutProgressPanel';
import type { Checkout } from '../money/moneyQueries';
import {
    isStubCheckout,
    loadRazorpayCheckout,
    openRazorpayCheckout,
} from '../money/razorpayCheckout';
import { useSubscription } from './billingQueries';
import { PlanCard } from './PlanCard';
import { ProCheckoutPanel } from './ProCheckoutPanel';
import type { ProCheckoutProgress } from './ProCheckoutPanel';
import { UpgradeDialog } from './UpgradeDialog';
import { WebhookEndpointPanel } from './WebhookEndpointPanel';

const PRO_CHECKOUT_DESCRIPTION = 'BayPulse Pro · 30 days';

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Try again in a moment.';
}

function PageHeader() {
    return (
        <div>
            <h1 className="text-page font-semibold">Billing & plan</h1>
            <p className="mt-1 text-body text-ink-2">
                Your plan, what it allows, and where BayPulse sends signed event webhooks
            </p>
        </div>
    );
}

export function BillingSettingsPage() {
    const subscription = useSubscription();
    const [isUpgradeOpen, setIsUpgradeOpen] = useState(false);
    const [progress, setProgress] = useState<ProCheckoutProgress | null>(null);

    async function startCheckout(checkout: Checkout): Promise<void> {
        // Close our dialog first: it lives in the top layer and would sit above Razorpay's window
        setIsUpgradeOpen(false);
        const previousPaidThrough = subscription.data?.paidThrough ?? null;

        function show(phase: CheckoutPhase, message: string | null = null): void {
            setProgress({ phase, checkout, previousPaidThrough, message });
        }

        if (isStubCheckout(checkout)) {
            show('stub');
            return;
        }

        show('opening');

        try {
            const Razorpay = await loadRazorpayCheckout();
            openRazorpayCheckout(Razorpay, checkout, PRO_CHECKOUT_DESCRIPTION, {
                onPaid: () => show('confirming'),
                onDismiss: () => show('dismissed'),
            });
            show('paying');
        } catch (error) {
            show('failed', errorMessage(error));
        }
    }

    if (subscription.isPending) {
        return (
            <div className="mx-auto flex max-w-5xl flex-col gap-6" aria-busy="true">
                <PageHeader />
                <div className="skeleton h-64 rounded-lg" />
                <div className="skeleton h-48 rounded-lg" />
            </div>
        );
    }

    if (subscription.isError) {
        return (
            <div className="mx-auto flex max-w-5xl flex-col gap-6">
                <PageHeader />
                <div className="flex flex-col items-start gap-3">
                    <ApiErrorAlert error={subscription.error} />
                    <Button variant="secondary" onClick={() => void subscription.refetch()}>
                        Retry
                    </Button>
                </div>
            </div>
        );
    }

    const data = subscription.data;
    let progressPanel: ReactNode = null;

    if (progress !== null) {
        progressPanel = (
            <ProCheckoutPanel
                key={progress.checkout.paymentId}
                progress={progress}
                onDismiss={() => setProgress(null)}
            />
        );
    }

    return (
        <div className="mx-auto flex max-w-5xl flex-col gap-6">
            <PageHeader />
            {progressPanel}
            <PlanCard subscription={data} onUpgrade={() => setIsUpgradeOpen(true)} />
            <WebhookEndpointPanel subscription={data} onUpgrade={() => setIsUpgradeOpen(true)} />

            {isUpgradeOpen && (
                <UpgradeDialog
                    pricePaise={data.pricePaise}
                    isRenewal={data.status === 'ACTIVE'}
                    onClose={() => setIsUpgradeOpen(false)}
                    onCheckout={(checkout) => void startCheckout(checkout)}
                />
            )}
        </div>
    );
}
