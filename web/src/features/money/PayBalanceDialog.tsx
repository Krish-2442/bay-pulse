import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '../../components/Button';
import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { Money } from '../../components/Money';
import { api, ApiError, newIdempotencyKey } from '../../lib/apiClient';
import { isFinalIdempotentAnswer } from '../appointments/appointmentRules';
import { moneyKeys, useBalances } from './moneyQueries';
import type { Checkout } from './moneyQueries';

interface PayBalanceDialogProps {
    operatorOrgId: string;
    onClose: () => void;
    onCheckout: (checkout: Checkout, operatorName: string) => void;
}

function CheckoutError({ error }: { error: unknown }) {
    if (error instanceof ApiError && error.code === 'BALANCE_CHANGED') {
        return (
            <FormAlert tone="warning" title="A new charge landed while you were paying.">
                The amount above is now up to date. Review it and pay again.
            </FormAlert>
        );
    }

    if (error instanceof ApiError && error.code === 'NOTHING_DUE') {
        return <FormAlert tone="info" title="Nothing is due to this operator any more." />;
    }

    return <ApiErrorAlert error={error} />;
}

/** Creates (or reuses) the gateway order. The amount always comes from the server. */
export function PayBalanceDialog({ operatorOrgId, onClose, onCheckout }: PayBalanceDialogProps) {
    const queryClient = useQueryClient();
    const balances = useBalances();
    // One key per open dialog: a double click, a 5xx retry and the client's 401 retry all reuse it,
    // so the server answers with the same order instead of creating a second one
    const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
    const balance = balances.data?.items.find((item) => item.operatorOrgId === operatorOrgId);
    const amountDue = balance?.balancePaise ?? 0;

    const mutation = useMutation({
        mutationFn: () =>
            api.post('/api/v1/payments/checkout', {
                body: { operatorOrgId },
                idempotencyKey,
            }),
        // 201 (new order) and 200 (open order reused) carry the same body, so both land here
        onSuccess: (checkout) => onCheckout(checkout, balance?.operatorName ?? 'this operator'),
        onError: (error) => {
            if (isFinalIdempotentAnswer(error)) {
                setIdempotencyKey(newIdempotencyKey());
            }

            if (
                error instanceof ApiError &&
                ['BALANCE_CHANGED', 'NOTHING_DUE'].includes(error.code)
            ) {
                void queryClient.invalidateQueries({ queryKey: moneyKeys.balances });
            }
        },
    });

    return (
        <Modal
            title="Pay balance"
            size="form"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button
                        disabled={amountDue <= 0}
                        isLoading={mutation.isPending}
                        onClick={() => mutation.mutate()}
                    >
                        Continue to payment
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-4">
                <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 rounded-md border border-line bg-sunken px-3 py-2.5 text-body">
                    <dt className="text-ink-3">Operator</dt>
                    <dd className="col-span-2 min-w-0 text-ink-1">
                        {balance?.operatorName ?? 'Loading...'}
                    </dd>
                    <dt className="text-ink-3">Amount due</dt>
                    <dd className="col-span-2 font-semibold text-ink-1">
                        <Money paise={amountDue} />
                    </dd>
                </dl>
                <p className="text-body text-ink-2">
                    You pay the full balance by UPI or card. It shows as paid once the payment
                    gateway confirms it, usually within a few seconds.
                </p>
                <CheckoutError error={mutation.error} />
            </div>
        </Modal>
    );
}
