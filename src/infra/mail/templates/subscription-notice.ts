import { formatFacilityDateTime, formatInr } from './format.js';
import { renderContent, type EmailContent, type RenderedEmail } from './layout.js';

export type SubscriptionNotice = 'ACTIVATED' | 'RENEWAL_REMINDER' | 'EXPIRED';

export interface SubscriptionNoticeData {
    notice: SubscriptionNotice;
    organizationName: string;
    periodEnd: string;
    timeZone: string;
    pricePaise: number;
    billingUrl: string;
}

export interface SubscriptionNoticeMessage {
    template: 'subscription-notice';
    to: string;
    data: SubscriptionNoticeData;
}

const noticeContent = (data: SubscriptionNoticeData, periodEnd: string): EmailContent => {
    const price = formatInr(data.pricePaise);
    const details = [
        { label: 'Organization', value: data.organizationName },
        { label: 'Plan', value: `Pro, ${price} per 30 days` },
    ];

    switch (data.notice) {
        case 'ACTIVATED':
            return {
                subject: `BayPulse Pro is active for ${data.organizationName}`,
                preheader: `Pro features are unlocked until ${periodEnd}.`,
                heading: 'Your Pro plan is active',
                paragraphs: [
                    'Payment received. Higher rate limits, the 30-day booking horizon, every ' +
                        'facility and door, monthly statements and outbound webhooks are unlocked.',
                ],
                details: [...details, { label: 'Active until', value: periodEnd }],
                action: { label: 'View billing', url: data.billingUrl },
            };
        case 'RENEWAL_REMINDER':
            return {
                subject: `BayPulse Pro for ${data.organizationName} ends on ${periodEnd}`,
                preheader: 'Renew now to keep Pro features without a gap.',
                heading: 'Your Pro plan ends in 3 days',
                paragraphs: [
                    'Pro does not renew automatically. Pay for the next 30 days before the end ' +
                        'date and the new period starts exactly when the current one ends.',
                ],
                details: [...details, { label: 'Ends', value: periodEnd }],
                action: { label: 'Renew Pro', url: data.billingUrl },
            };
        case 'EXPIRED':
            return {
                subject: `BayPulse Pro for ${data.organizationName} has ended`,
                preheader: 'Your organization is back on the Free plan.',
                heading: 'Your Pro plan has ended',
                paragraphs: [
                    'Your organization is back on the Free plan. Existing appointments, ledgers ' +
                        'and past statements stay available. New bookings follow Free plan limits.',
                ],
                details: [...details, { label: 'Ended', value: periodEnd }],
                action: { label: 'Upgrade again', url: data.billingUrl },
            };
    }
};

export const renderSubscriptionNotice = (data: SubscriptionNoticeData): RenderedEmail => {
    const periodEnd = formatFacilityDateTime(data.periodEnd, data.timeZone);
    return renderContent(noticeContent(data, periodEnd));
};
