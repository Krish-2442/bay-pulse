import type { ReactNode } from 'react';

import { CopyableCode } from '../../components/CopyableCode';
import { Money } from '../../components/Money';
import { formatDuration, zoneLabel } from '../yard-board/facilityTime';
import type { FacilityPolicy } from './bookingRules';

interface FacilityPolicyCardProps {
    policy: FacilityPolicy;
    bookingCode: string;
    nowMs: number;
}

interface PolicyRow {
    label: string;
    value: ReactNode;
}

function policyRowsFor(policy: FacilityPolicy, nowMs: number): PolicyRow[] {
    const longestBooking = policy.maxSlotsPerBooking * policy.slotMinutes;
    const horizon =
        policy.bookingHorizonDays === 1
            ? 'today only'
            : `${policy.bookingHorizonDays} days, today included`;

    return [
        { label: 'Operator', value: policy.operatorName },
        { label: 'Time zone', value: zoneLabel(policy.timezone, nowMs) },
        {
            label: 'Opening hours',
            value: (
                <span className="tabular-nums">
                    {policy.opensAt}–{policy.closesAt}
                </span>
            ),
        },
        {
            label: 'Slot length',
            value: (
                <span className="tabular-nums">
                    {policy.slotMinutes} min, up to {policy.maxSlotsPerBooking} in a row (
                    {formatDuration(longestBooking)})
                </span>
            ),
        },
        { label: 'Book ahead', value: horizon },
        {
            label: 'Grace period',
            value: <span className="tabular-nums">{policy.graceMinutes} min after the start</span>,
        },
        {
            label: 'Late-cancel window',
            value: (
                <span className="tabular-nums">
                    {formatDuration(policy.lateCancelWindowMinutes)} before the start
                </span>
            ),
        },
        { label: 'Late-cancel fee', value: <Money paise={policy.lateCancelFeePaise} /> },
        { label: 'No-show fee', value: <Money paise={policy.noShowFeePaise} /> },
    ];
}

/** The rules a carrier agrees to before booking, exactly as the booking-code lookup returned them. */
export function FacilityPolicyCard({ policy, bookingCode, nowMs }: FacilityPolicyCardProps) {
    return (
        <section className="rounded-lg border border-line bg-surface shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
                <h2 className="text-title font-semibold">{policy.name}</h2>
                <CopyableCode value={bookingCode} label="booking code" />
            </div>
            <dl className="grid gap-x-6 gap-y-2.5 px-4 py-3 text-body sm:grid-cols-2">
                {policyRowsFor(policy, nowMs).map((row) => (
                    <div key={row.label} className="flex min-w-0 justify-between gap-4">
                        <dt className="text-ink-3">{row.label}</dt>
                        <dd className="min-w-0 text-right text-ink-1">{row.value}</dd>
                    </div>
                ))}
            </dl>
            <p className="border-t border-line px-4 py-2.5 text-meta text-ink-3">
                Cancelling inside the late-cancel window, or missing the grace period, charges your
                company the fee shown. Free waiting time at the dock is set by the operator and is
                not part of the booking rules.
            </p>
        </section>
    );
}
