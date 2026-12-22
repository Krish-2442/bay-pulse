import { CircleCheck } from 'lucide-react';
import type { ReactNode } from 'react';

import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { FormAlert } from '../../components/FormAlert';
import { Money } from '../../components/Money';
import { formatIstDateTime } from '../money/moneyFormat';
import type { Subscription } from './billingQueries';

interface PlanCardProps {
    subscription: Subscription;
    onUpgrade: () => void;
}

interface UsageRowProps {
    label: string;
    children: ReactNode;
}

function UsageRow({ label, children }: UsageRowProps) {
    return (
        <>
            <dt className="text-ink-3">{label}</dt>
            <dd className="col-span-2 flex flex-wrap items-center gap-2 text-ink-1 tabular-nums">
                {children}
            </dd>
        </>
    );
}

function PlanStatus({ subscription }: { subscription: Subscription }) {
    const { status, currentPeriod, paidThrough } = subscription;

    if (status === 'ACTIVE' && paidThrough !== null) {
        const renewedAhead = currentPeriod !== null && paidThrough !== currentPeriod.endsAt;

        return (
            <p className="text-body text-ink-2">
                Pro until <span className="tabular-nums">{formatIstDateTime(paidThrough)}</span> IST
                {renewedAhead && ' (already extended past the current period)'}
            </p>
        );
    }

    if (status === 'EXPIRED' && paidThrough !== null) {
        return (
            <FormAlert tone="warning" title={`Pro ended on ${formatIstDateTime(paidThrough)} IST`}>
                Your facilities, doors and history are kept, but Free limits apply again until you
                renew.
            </FormAlert>
        );
    }

    return <p className="text-body text-ink-2">You are on the Free plan.</p>;
}

function UpgradeButton({ subscription, onUpgrade }: PlanCardProps) {
    if (subscription.status === 'ACTIVE') {
        return (
            <Button variant="secondary" onClick={onUpgrade}>
                Extend by 30 days
            </Button>
        );
    }

    return (
        <Button onClick={onUpgrade}>
            {subscription.status === 'EXPIRED' ? 'Renew Pro' : 'Upgrade to Pro'}
        </Button>
    );
}

export function PlanCard({ subscription, onUpgrade }: PlanCardProps) {
    const { plan, limits, usage, features, pricePaise } = subscription;
    const isPro = plan === 'PRO';
    const facilityLimit = limits.facilities;
    const doorLimit = limits.activeDoorsPerFacility;
    const atFacilityLimit = facilityLimit !== null && usage.facilities >= facilityLimit;

    return (
        <section className="rounded-lg border border-line bg-surface shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
                <div className="flex items-center gap-2">
                    <h2 className="text-title font-semibold">Plan</h2>
                    {isPro ? (
                        <Badge tone="success" icon={<CircleCheck className="size-3.5" />}>
                            Pro
                        </Badge>
                    ) : (
                        <Badge tone="neutral">Free</Badge>
                    )}
                </div>
                <UpgradeButton subscription={subscription} onUpgrade={onUpgrade} />
            </div>
            <div className="flex flex-col gap-4 p-5">
                <PlanStatus subscription={subscription} />
                <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 text-body sm:max-w-xl">
                    <UsageRow label="Facilities">
                        {usage.facilities} / {facilityLimit ?? 'unlimited'}
                        {atFacilityLimit && <Badge tone="warning">At Free limit</Badge>}
                    </UsageRow>
                    <UsageRow label="Active dock doors">
                        {usage.activeDoors} active ·{' '}
                        {doorLimit === null ? 'unlimited' : `up to ${doorLimit}`} per facility
                    </UsageRow>
                    <UsageRow label="Booking window">
                        {limits.bookingHorizonDays} days ahead
                    </UsageRow>
                    <UsageRow label="Request limit">{limits.requestsPerMinute} per minute</UsageRow>
                    <UsageRow label="Webhooks">
                        {features.outboundWebhooks ? 'Included' : 'Pro only'}
                    </UsageRow>
                    <UsageRow label="Statements">
                        {features.monthlyStatements ? 'Generated monthly' : 'Pro only'}
                    </UsageRow>
                    <UsageRow label="Pro price">
                        <Money paise={pricePaise} /> per 30 days
                    </UsageRow>
                </dl>
            </div>
        </section>
    );
}
