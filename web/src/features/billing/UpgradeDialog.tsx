import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '../../components/Button';
import { ApiErrorAlert } from '../../components/FormAlert';
import { Modal } from '../../components/Modal';
import { Money } from '../../components/Money';
import { api, newIdempotencyKey } from '../../lib/apiClient';
import { isFinalIdempotentAnswer } from '../appointments/appointmentRules';
import type { Checkout } from '../money/moneyQueries';

interface UpgradeDialogProps {
    pricePaise: number;
    isRenewal: boolean;
    onClose: () => void;
    onCheckout: (checkout: Checkout) => void;
}

const PRO_BENEFITS = [
    'Unlimited facilities and active dock doors',
    'Carriers can book 30 days ahead instead of 7',
    '600 requests a minute instead of 60',
    'Signed outbound webhooks and monthly PDF statements',
];

/** Creates (or reuses) the Pro order. The price always comes from the server. */
export function UpgradeDialog({ pricePaise, isRenewal, onClose, onCheckout }: UpgradeDialogProps) {
    // One key per open dialog, so a double click or a retry gets the same order back
    const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);

    const mutation = useMutation({
        mutationFn: () =>
            api.post('/api/v1/billing/checkout', { body: { plan: 'PRO' }, idempotencyKey }),
        // 201 (new order) and 200 (open order reused) carry the same body
        onSuccess: (checkout) => onCheckout(checkout),
        onError: (error) => {
            if (isFinalIdempotentAnswer(error)) {
                setIdempotencyKey(newIdempotencyKey());
            }
        },
    });

    return (
        <Modal
            title={isRenewal ? 'Extend Pro by 30 days' : 'Upgrade to Pro'}
            size="form"
            canDismiss={!mutation.isPending}
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button isLoading={mutation.isPending} onClick={() => mutation.mutate()}>
                        Continue to payment
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-4">
                <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 rounded-md border border-line bg-sunken px-3 py-2.5 text-body">
                    <dt className="text-ink-3">Plan</dt>
                    <dd className="col-span-2 text-ink-1">BayPulse Pro, 30 days</dd>
                    <dt className="text-ink-3">Price</dt>
                    <dd className="col-span-2 font-semibold text-ink-1">
                        <Money paise={pricePaise} />
                    </dd>
                </dl>
                <ul className="flex list-disc flex-col gap-1 pl-5 text-body text-ink-2">
                    {PRO_BENEFITS.map((benefit) => (
                        <li key={benefit}>{benefit}</li>
                    ))}
                </ul>
                <p className="text-body text-ink-2">
                    {isRenewal
                        ? 'The new 30 days start when your current period ends, so you lose nothing by paying early.'
                        : 'Pro starts as soon as the payment gateway confirms the payment, usually within a few seconds.'}
                </p>
                <ApiErrorAlert error={mutation.error} />
            </div>
        </Modal>
    );
}
