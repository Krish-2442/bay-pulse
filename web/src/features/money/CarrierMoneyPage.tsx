import { CreditCard, Wallet } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { Button } from '../../components/Button';
import { ApiErrorAlert } from '../../components/FormAlert';
import { Money } from '../../components/Money';
import { CheckoutProgressPanel } from './CheckoutProgressPanel';
import type { CheckoutPhase, CheckoutProgress } from './CheckoutProgressPanel';
import { useBalances } from './moneyQueries';
import type { Balance, Checkout } from './moneyQueries';
import { PayBalanceDialog } from './PayBalanceDialog';
import { PaymentsTable } from './PaymentsTable';
import { isStubCheckout, loadRazorpayCheckout, openRazorpayCheckout } from './razorpayCheckout';
import { StatementsPanel } from './StatementsPanel';

interface BalanceCardProps {
    balance: Balance;
    onPay: () => void;
}

function balanceDetail(paise: number): string {
    if (paise > 0) {
        return 'You owe this operator';
    }

    return paise < 0 ? 'Credit in your favour' : 'Settled';
}

function BalanceCard({ balance, onPay }: BalanceCardProps) {
    return (
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-sm">
            <div>
                <p className="truncate text-label font-semibold text-ink-3">
                    {balance.operatorName}
                </p>
                <p className="mt-1 text-kpi font-semibold text-ink-1">
                    <Money paise={balance.balancePaise} />
                </p>
                <p className="mt-1 text-meta text-ink-2">{balanceDetail(balance.balancePaise)}</p>
            </div>
            <Button
                disabled={balance.balancePaise <= 0}
                onClick={onPay}
                icon={<CreditCard className="size-4" aria-hidden="true" />}
                className="self-start"
            >
                Pay balance
            </Button>
        </div>
    );
}

function BalanceCards({ onPay }: { onPay: (operatorOrgId: string) => void }) {
    const balances = useBalances();

    if (balances.isPending) {
        return (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
                {[0, 1, 2].map((index) => (
                    <div key={index} className="skeleton h-36 rounded-lg" />
                ))}
            </div>
        );
    }

    if (balances.isError) {
        return (
            <div className="flex flex-col items-start gap-3">
                <ApiErrorAlert error={balances.error} />
                <Button variant="secondary" onClick={() => void balances.refetch()}>
                    Retry
                </Button>
            </div>
        );
    }

    if (balances.data.items.length === 0) {
        return (
            <div className="flex flex-col items-center rounded-lg border border-line bg-surface px-6 py-12 text-center shadow-sm">
                <Wallet className="size-6 text-ink-3" aria-hidden="true" />
                <p className="mt-3 text-title font-medium text-ink-1">No balances yet</p>
                <p className="mt-1 text-body text-ink-2">
                    Fees and charges from your appointments appear here, one card per operator.
                </p>
            </div>
        );
    }

    return (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {balances.data.items.map((balance) => (
                <BalanceCard
                    key={balance.operatorOrgId}
                    balance={balance}
                    onPay={() => onPay(balance.operatorOrgId)}
                />
            ))}
        </div>
    );
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Try again in a moment.';
}

export function CarrierMoneyPage() {
    const balances = useBalances();
    const [payingOperatorId, setPayingOperatorId] = useState<string | null>(null);
    const [progress, setProgress] = useState<CheckoutProgress | null>(null);
    const operators =
        balances.data?.items.map((item) => ({ id: item.operatorOrgId, name: item.operatorName })) ??
        [];

    async function startCheckout(checkout: Checkout, operatorName: string): Promise<void> {
        // Close our dialog first: it lives in the top layer and would sit above Razorpay's window
        setPayingOperatorId(null);

        function show(phase: CheckoutPhase, message: string | null = null): void {
            setProgress({ phase, checkout, operatorName, message });
        }

        if (isStubCheckout(checkout)) {
            show('stub');
            return;
        }

        show('opening');

        try {
            const Razorpay = await loadRazorpayCheckout();
            openRazorpayCheckout(Razorpay, checkout, `Balance with ${operatorName}`, {
                onPaid: () => show('confirming'),
                onDismiss: () => show('dismissed'),
            });
            show('paying');
        } catch (error) {
            show('failed', errorMessage(error));
        }
    }

    let progressPanel: ReactNode = null;

    if (progress !== null) {
        progressPanel = (
            <CheckoutProgressPanel
                key={progress.checkout.paymentId}
                progress={progress}
                onDismiss={() => setProgress(null)}
            />
        );
    }

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-8">
            <div>
                <h1 className="text-page font-semibold">Balances & payments</h1>
                <p className="mt-1 text-body text-ink-2">
                    What your company owes each warehouse operator, what you have paid, and your
                    monthly statements
                </p>
            </div>

            {progressPanel}

            <section aria-label="Balances" className="flex flex-col gap-3">
                <h2 className="text-title font-semibold">Balances</h2>
                <BalanceCards onPay={setPayingOperatorId} />
            </section>

            <PaymentsTable counterparty="operator" />

            <StatementsPanel counterparties={operators} counterpartyLabel="Operator" />

            {payingOperatorId !== null && (
                <PayBalanceDialog
                    operatorOrgId={payingOperatorId}
                    onClose={() => setPayingOperatorId(null)}
                    onCheckout={(checkout, operatorName) =>
                        void startCheckout(checkout, operatorName)
                    }
                />
            )}
        </div>
    );
}
