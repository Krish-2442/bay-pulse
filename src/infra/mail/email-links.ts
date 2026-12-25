import { env } from '../../config/env.js';

// Every link an email can carry. Paths and query names must match web/src/router.tsx and the page
// behind each route; tests/unit/email-links.test.ts checks both.
const appUrl = (path: string, query: Record<string, string> = {}): string => {
    const url = new URL(path, env.APP_ORIGIN);

    for (const [name, value] of Object.entries(query)) {
        url.searchParams.set(name, value);
    }

    return url.toString();
};

export const verifyEmailUrl = (token: string): string => appUrl('/verify-email', { token });

export const acceptInvitationUrl = (token: string): string => {
    return appUrl('/invitations/accept', { token });
};

/** Opens the booking's drawer on the carrier's own list; /appointments is for operator staff. */
export const carrierAppointmentUrl = (appointmentId: string): string => {
    return appUrl('/carrier/appointments', { appointment: appointmentId });
};

/** No date in the link: the board opens on the facility's current day. */
export const yardBoardUrl = (facilityId: string): string => {
    return appUrl('/yard-board', { facility: facilityId });
};

/** Balances, payments, receipts and statements share one carrier page. */
export const carrierMoneyUrl = (): string => appUrl('/carrier/money');

export const operatorLedgerUrl = (carrierOrgId: string): string => {
    return appUrl('/ledger', { carrier: carrierOrgId });
};

export const billingSettingsUrl = (): string => appUrl('/settings/billing');
