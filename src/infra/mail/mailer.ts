import { env } from '../../config/env.js';
import { createLogger } from '../../shared/logger.js';

export interface VerifyEmailMessage {
    template: 'verify-email';
    to: string;
    data: {
        displayName: string;
        verifyUrl: string;
    };
}

export interface InvitationMessage {
    template: 'invitation';
    to: string;
    data: {
        organizationName: string;
        inviterName: string;
        role: string;
        acceptUrl: string;
    };
}

export type MailMessage = VerifyEmailMessage | InvitationMessage;

const logger = createLogger('mail');

/**
 * Log transport. Outside production the full message, link included, goes to the log so a
 * developer can follow it. An SMTP transport replaces this body behind the same signature, so
 * callers never change.
 */
export const sendMail = async (message: MailMessage): Promise<void> => {
    // A production log line must never carry a single-use link.
    if (env.NODE_ENV === 'production') {
        logger.error({ template: message.template }, 'No mail transport configured; dropped');
        return;
    }

    logger.info({ mail: message }, 'Mail captured by the log transport');
};
