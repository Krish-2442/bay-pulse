import { renderAppointmentFee, type AppointmentFeeMessage } from './appointment-fee.js';
import {
    renderAppointmentReminder,
    type AppointmentReminderMessage,
} from './appointment-reminder.js';
import {
    renderBookingConfirmation,
    type BookingConfirmationMessage,
} from './booking-confirmation.js';
import { renderDepartureSummary, type DepartureSummaryMessage } from './departure-summary.js';
import { renderDetentionAlert, type DetentionAlertMessage } from './detention-alert.js';
import { renderInvitation, type InvitationMessage } from './invitation.js';
import type { RenderedEmail } from './layout.js';
import { renderMonthlyStatement, type MonthlyStatementMessage } from './monthly-statement.js';
import { renderPaymentReceipt, type PaymentReceiptMessage } from './payment-receipt.js';
import { renderSubscriptionNotice, type SubscriptionNoticeMessage } from './subscription-notice.js';
import { renderVerifyEmail, type VerifyEmailMessage } from './verify-email.js';

export type MailMessage =
    | VerifyEmailMessage
    | InvitationMessage
    | BookingConfirmationMessage
    | AppointmentReminderMessage
    | DetentionAlertMessage
    | AppointmentFeeMessage
    | DepartureSummaryMessage
    | PaymentReceiptMessage
    | MonthlyStatementMessage
    | SubscriptionNoticeMessage;

export type MailTemplate = MailMessage['template'];

// No default branch: adding a message type without a case here fails the typecheck.
export const renderEmail = (message: MailMessage): RenderedEmail => {
    switch (message.template) {
        case 'verify-email':
            return renderVerifyEmail(message.data);
        case 'invitation':
            return renderInvitation(message.data);
        case 'booking-confirmation':
            return renderBookingConfirmation(message.data);
        case 'appointment-reminder':
            return renderAppointmentReminder(message.data);
        case 'detention-alert':
            return renderDetentionAlert(message.data);
        case 'appointment-fee':
            return renderAppointmentFee(message.data);
        case 'departure-summary':
            return renderDepartureSummary(message.data);
        case 'payment-receipt':
            return renderPaymentReceipt(message.data);
        case 'monthly-statement':
            return renderMonthlyStatement(message.data);
        case 'subscription-notice':
            return renderSubscriptionNotice(message.data);
    }
};
