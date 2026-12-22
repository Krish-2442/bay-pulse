import { RefreshCw, X } from 'lucide-react';

import { Button } from '../../components/Button';
import { CopyableCode } from '../../components/CopyableCode';
import { FormAlert } from '../../components/FormAlert';
import { Money } from '../../components/Money';
import type { CheckoutPhase } from '../money/CheckoutProgressPanel';
import type { Checkout } from '../money/moneyQueries';
import { formatIstDateTime } from '../money/moneyFormat';
import { usePlanConfirmation } from './billingQueries';

export interface ProCheckoutProgress {
    phase: CheckoutPhase;
    checkout: Checkout;
    // paidThrough before this checkout; confirmation waits for it to move
    previousPaidThrough: string | null;
    message: string | null;
}

interface ProCheckoutPanelProps {
    progress: ProCheckoutProgress;
    onDismiss: () => void;
}

interface ConfirmationProps {
    checkout: Checkout;
    previousPaidThrough: string | null;
}

function PlanConfirmationStatus({ checkout, previousPaidThrough }: ConfirmationProps) {
    const { state, subscription, checkAgain } = usePlanConfirmation(
        checkout.paymentId,
        previousPaidThrough,
    );

    switch (state) {
        case 'confirmed': {
            const paidThrough = subscription?.paidThrough ?? null;

            return (
                <FormAlert tone="success" title="Pro is active">
                    Payment confirmed.
                    {paidThrough !== null &&
                        ` Pro now runs until ${formatIstDateTime(paidThrough)} IST.`}
                </FormAlert>
            );
        }
        case 'stalled':
            return (
                <div className="flex flex-col items-start gap-3">
                    <FormAlert tone="warning" title="Still waiting for confirmation">
                        The payment gateway has not confirmed this payment yet. If you paid, Pro
                        turns on here once the confirmation arrives.
                    </FormAlert>
                    <Button
                        variant="secondary"
                        onClick={checkAgain}
                        icon={<RefreshCw className="size-4" aria-hidden="true" />}
                    >
                        Check again
                    </Button>
                </div>
            );
        case 'confirming':
            return (
                <FormAlert tone="info" title="Confirming payment...">
                    Waiting for the payment gateway to confirm. This page updates on its own.
                </FormAlert>
            );
    }
}

function StubGatewayNotice({ checkout, previousPaidThrough }: ConfirmationProps) {
    return (
        <div className="flex flex-col gap-4">
            <FormAlert tone="info" title="Local test gateway">
                No payment window opens in local development. Pro turns on when a signed capture
                webhook for this order reaches the API, exactly like a real Razorpay confirmation.
            </FormAlert>
            <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 text-body sm:max-w-xl">
                <dt className="text-ink-3">Amount (paise)</dt>
                <dd className="col-span-2 text-ink-1">
                    <Money paise={checkout.amountPaise} />{' '}
                    <span className="font-mono text-meta text-ink-3">{checkout.amountPaise}</span>
                </dd>
                <dt className="self-center text-ink-3">Order ID</dt>
                <dd className="col-span-2 min-w-0">
                    <CopyableCode value={checkout.orderId} label="order ID" />
                </dd>
            </dl>
            <PlanConfirmationStatus checkout={checkout} previousPaidThrough={previousPaidThrough} />
        </div>
    );
}

function PhaseBody({ progress }: { progress: ProCheckoutProgress }) {
    const { phase, checkout, previousPaidThrough } = progress;

    switch (phase) {
        case 'stub':
            return (
                <StubGatewayNotice checkout={checkout} previousPaidThrough={previousPaidThrough} />
            );
        case 'opening':
            return <FormAlert tone="info" title="Opening Razorpay Checkout..." />;
        case 'paying':
            return <FormAlert tone="info" title="Complete the payment in the Razorpay window." />;
        case 'confirming':
            return (
                <PlanConfirmationStatus
                    checkout={checkout}
                    previousPaidThrough={previousPaidThrough}
                />
            );
        case 'dismissed':
            return (
                <FormAlert tone="info" title="Payment window closed">
                    If you did not finish paying, nothing was charged. The order stays open for 30
                    minutes, so the same button picks it up again.
                </FormAlert>
            );
        case 'failed':
            return (
                <FormAlert tone="danger" title="Razorpay Checkout could not open">
                    {progress.message}
                </FormAlert>
            );
    }
}

// On the page, not in a dialog: our dialogs sit in the top layer and would cover Razorpay's window
export function ProCheckoutPanel({ progress, onDismiss }: ProCheckoutPanelProps) {
    const canDismiss = progress.phase !== 'opening' && progress.phase !== 'paying';

    return (
        <section
            aria-label="Pro payment progress"
            className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-sm"
        >
            <div className="flex items-center justify-between gap-3">
                <h2 className="text-title font-semibold">Pro plan payment</h2>
                {canDismiss && (
                    <Button
                        variant="ghost"
                        aria-label="Hide payment progress"
                        className="px-2"
                        onClick={onDismiss}
                        icon={<X className="size-4" aria-hidden="true" />}
                    />
                )}
            </div>
            <PhaseBody progress={progress} />
        </section>
    );
}
