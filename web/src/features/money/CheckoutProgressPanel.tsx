import { RefreshCw, X } from 'lucide-react';

import { Button } from '../../components/Button';
import { CopyableCode } from '../../components/CopyableCode';
import { FormAlert } from '../../components/FormAlert';
import { Money } from '../../components/Money';
import { usePaymentConfirmation } from './moneyQueries';
import type { Checkout } from './moneyQueries';

export type CheckoutPhase = 'stub' | 'opening' | 'paying' | 'confirming' | 'dismissed' | 'failed';

export interface CheckoutProgress {
    phase: CheckoutPhase;
    checkout: Checkout;
    operatorName: string;
    message: string | null;
}

interface CheckoutProgressPanelProps {
    progress: CheckoutProgress;
    onDismiss: () => void;
}

interface ConfirmationProps {
    checkout: Checkout;
    operatorName: string;
}

function PaymentConfirmationStatus({ checkout, operatorName }: ConfirmationProps) {
    const { state, payment, checkAgain } = usePaymentConfirmation(checkout.paymentId);

    switch (state) {
        case 'captured':
            return (
                <FormAlert tone="success" title="Payment confirmed">
                    <Money paise={payment?.amountPaise ?? checkout.amountPaise} /> paid to{' '}
                    {operatorName}. Your balance and payment history are up to date, and the receipt
                    is being prepared.
                </FormAlert>
            );
        case 'expired':
            return (
                <FormAlert tone="warning" title="This payment order expired">
                    Nothing was captured for it. Use Pay balance to start a new payment.
                </FormAlert>
            );
        case 'stalled':
            return (
                <div className="flex flex-col items-start gap-3">
                    <FormAlert tone="warning" title="Still waiting for confirmation">
                        The payment gateway has not confirmed this payment yet. If you paid, it will
                        appear here once the confirmation arrives.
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

function StubGatewayNotice({ checkout, operatorName }: ConfirmationProps) {
    return (
        <div className="flex flex-col gap-4">
            <FormAlert tone="info" title="Local test gateway">
                No payment window opens in local development. This order settles when a signed
                capture webhook for it reaches the API, exactly like a real Razorpay confirmation.
            </FormAlert>
            <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 text-body sm:max-w-xl">
                <dt className="text-ink-3">Operator</dt>
                <dd className="col-span-2 min-w-0 text-ink-1">{operatorName}</dd>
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
            <PaymentConfirmationStatus checkout={checkout} operatorName={operatorName} />
        </div>
    );
}

function PhaseBody({ progress }: { progress: CheckoutProgress }) {
    const { phase, checkout, operatorName } = progress;

    switch (phase) {
        case 'stub':
            return <StubGatewayNotice checkout={checkout} operatorName={operatorName} />;
        case 'opening':
            return <FormAlert tone="info" title="Opening Razorpay Checkout..." />;
        case 'paying':
            return <FormAlert tone="info" title="Complete the payment in the Razorpay window." />;
        case 'confirming':
            return <PaymentConfirmationStatus checkout={checkout} operatorName={operatorName} />;
        case 'dismissed':
            return (
                <FormAlert tone="info" title="Payment window closed">
                    If you did not finish paying, nothing was charged. The order stays open for 30
                    minutes, so Pay balance picks it up again.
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

/**
 * Lives on the page, not in a dialog: our dialogs sit in the browser's top layer, which would cover
 * Razorpay's own payment window.
 */
export function CheckoutProgressPanel({ progress, onDismiss }: CheckoutProgressPanelProps) {
    const canDismiss = progress.phase !== 'opening' && progress.phase !== 'paying';

    return (
        <section
            aria-label="Payment progress"
            className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-sm"
        >
            <div className="flex items-center justify-between gap-3">
                <h2 className="text-title font-semibold">Payment to {progress.operatorName}</h2>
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
