import type { MailMessage } from '../../src/infra/mail/templates/index.js';

export interface TemplateCase {
    name: string;
    message: MailMessage;
    actionUrl: string;
    expected: string[];
}

export const APP = 'http://localhost:5173';
export const IST = 'Asia/Kolkata';
// 09:00 UTC is 2:30 pm in Bhiwandi (UTC+5:30).
export const STARTS_AT = '2026-12-03T09:00:00.000Z';
const ENDS_AT = '2026-12-03T10:00:00.000Z';
const TO = 'dispatcher@sahyadri.example';

export const departure = {
    facilityName: 'Bhiwandi DC-1',
    timeZone: IST,
    doorCode: 'D-04',
    loadReference: 'LR-88213',
    checkedInAt: STARTS_AT,
    departedAt: '2026-12-03T13:05:00.000Z',
    dwellMinutes: 245,
    freeMinutes: 120,
    palletCount: 4,
    lumperPaise: 60_000,
    detentionBlocks: 3,
    detentionPaise: 150_000,
    appointmentUrl: `${APP}/appointments/0193a1b2`,
};

const subscription = {
    organizationName: 'Bhiwandi DC-1 Operations',
    periodEnd: '2027-01-02T09:00:00.000Z',
    timeZone: IST,
    pricePaise: 299_900,
    billingUrl: `${APP}/billing`,
};

// One sample per template and variant: shared by the unit tests and the Mailpit preview.
export const TEMPLATE_CASES: TemplateCase[] = [
    {
        name: 'verify-email',
        message: {
            template: 'verify-email',
            to: TO,
            data: { displayName: 'Asha Patil', verifyUrl: `${APP}/verify-email?token=abc` },
        },
        actionUrl: `${APP}/verify-email?token=abc`,
        expected: ['Asha Patil', 'expires in 24 hours'],
    },
    {
        name: 'invitation',
        message: {
            template: 'invitation',
            to: TO,
            data: {
                organizationName: 'Sahyadri Logistics',
                inviterName: 'Ravi Kulkarni',
                role: 'CARRIER_DISPATCHER',
                acceptUrl: `${APP}/invitations/accept?token=xyz`,
            },
        },
        actionUrl: `${APP}/invitations/accept?token=xyz`,
        expected: ['Sahyadri Logistics', 'Ravi Kulkarni', 'Carrier dispatcher', '7 days'],
    },
    {
        name: 'booking-confirmation',
        message: {
            template: 'booking-confirmation',
            to: TO,
            data: {
                facilityName: 'Bhiwandi DC-1',
                timeZone: IST,
                doorCode: 'D-04',
                doorType: 'REEFER',
                startsAt: STARTS_AT,
                endsAt: ENDS_AT,
                loadReference: 'LR-88213',
                palletCount: 4,
                graceMinutes: 15,
                appointmentUrl: `${APP}/appointments/0193a1b2`,
            },
        },
        actionUrl: `${APP}/appointments/0193a1b2`,
        expected: ['Bhiwandi DC-1', 'D-04 (reefer)', 'LR-88213', 'Thu, 3 Dec, 2026', '3:30'],
    },
    {
        name: 'appointment-reminder',
        message: {
            template: 'appointment-reminder',
            to: TO,
            data: {
                facilityName: 'Bhiwandi DC-1',
                timeZone: IST,
                doorCode: 'D-04',
                startsAt: STARTS_AT,
                loadReference: 'LR-88213',
                graceMinutes: 15,
                appointmentUrl: `${APP}/appointments/0193a1b2`,
            },
        },
        actionUrl: `${APP}/appointments/0193a1b2`,
        expected: ['LR-88213', 'D-04', '15 minutes after the start time'],
    },
    {
        name: 'detention-alert',
        message: {
            template: 'detention-alert',
            to: 'ops@bhiwandi.example',
            data: {
                facilityName: 'Bhiwandi DC-1',
                timeZone: IST,
                doorCode: 'D-04',
                carrierName: 'Sahyadri Logistics',
                loadReference: 'LR-88213',
                clockStartedAt: STARTS_AT,
                freeMinutes: 120,
                detentionBlockPaise: 50_000,
                boardUrl: `${APP}/yard`,
            },
        },
        actionUrl: `${APP}/yard`,
        expected: ['Sahyadri Logistics', 'free time of 2 h', '₹500.00', '4:30'],
    },
    {
        name: 'appointment-fee (no-show)',
        message: {
            template: 'appointment-fee',
            to: TO,
            data: {
                feeType: 'NO_SHOW',
                facilityName: 'Bhiwandi DC-1',
                timeZone: IST,
                startsAt: STARTS_AT,
                loadReference: 'LR-88213',
                amountPaise: 150_000,
                balancesUrl: `${APP}/balances`,
            },
        },
        actionUrl: `${APP}/balances`,
        expected: ['No-show fee', '₹1,500.00', 'grace period'],
    },
    {
        name: 'appointment-fee (late cancel)',
        message: {
            template: 'appointment-fee',
            to: TO,
            data: {
                feeType: 'LATE_CANCEL',
                facilityName: 'Bhiwandi DC-1',
                timeZone: IST,
                startsAt: STARTS_AT,
                loadReference: 'LR-88213',
                amountPaise: 75_000,
                balancesUrl: `${APP}/balances`,
            },
        },
        actionUrl: `${APP}/balances`,
        expected: ['Late cancellation fee', '₹750.00', 'late-cancellation window'],
    },
    {
        name: 'departure-summary',
        message: { template: 'departure-summary', to: TO, data: departure },
        actionUrl: departure.appointmentUrl,
        expected: [
            '4 h 5 min',
            '₹600.00 (4 pallets)',
            '-₹1,500.00 (3 x 15 min)',
            '₹900.00 credited to you',
        ],
    },
    {
        name: 'payment-receipt',
        message: {
            template: 'payment-receipt',
            to: TO,
            data: {
                payeeName: 'Bhiwandi DC-1 Operations',
                amountPaise: 1_234_550,
                method: 'UPI',
                gatewayPaymentId: 'pay_Q7mXc2LbT9',
                capturedAt: STARTS_AT,
                timeZone: IST,
                paymentUrl: `${APP}/payments/0193a1b3`,
            },
        },
        actionUrl: `${APP}/payments/0193a1b3`,
        expected: ['₹12,345.50', 'UPI', 'pay_Q7mXc2LbT9'],
    },
    {
        name: 'monthly-statement',
        message: {
            template: 'monthly-statement',
            to: TO,
            data: {
                recipient: 'CARRIER',
                counterpartyName: 'Bhiwandi DC-1 Operations',
                month: '2026-11',
                closingBalancePaise: 245_000,
                statementsUrl: `${APP}/statements?month=2026-11`,
            },
        },
        actionUrl: `${APP}/statements?month=2026-11`,
        expected: ['November 2026', 'You owe ₹2,450.00'],
    },
    {
        name: 'subscription-notice (activated)',
        message: {
            template: 'subscription-notice',
            to: 'admin@bhiwandi.example',
            data: { notice: 'ACTIVATED', ...subscription },
        },
        actionUrl: subscription.billingUrl,
        expected: ['Pro, ₹2,999.00 per 30 days', 'Sat, 2 Jan, 2027'],
    },
    {
        name: 'subscription-notice (renewal reminder)',
        message: {
            template: 'subscription-notice',
            to: 'admin@bhiwandi.example',
            data: { notice: 'RENEWAL_REMINDER', ...subscription },
        },
        actionUrl: subscription.billingUrl,
        expected: ['ends in 3 days', 'Renew Pro'],
    },
    {
        name: 'subscription-notice (expired)',
        message: {
            template: 'subscription-notice',
            to: 'admin@bhiwandi.example',
            data: { notice: 'EXPIRED', ...subscription },
        },
        actionUrl: subscription.billingUrl,
        expected: ['back on the Free plan', 'Upgrade again'],
    },
];
