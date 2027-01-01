import { renderContent, type RenderedEmail } from './layout.js';

export interface VerifyEmailData {
    displayName: string;
    verifyUrl: string;
}

export interface VerifyEmailMessage {
    template: 'verify-email';
    to: string;
    data: VerifyEmailData;
}

export const renderVerifyEmail = (data: VerifyEmailData): RenderedEmail =>
    renderContent({
        subject: 'Confirm your email address for BayPulse',
        preheader: 'Confirm your registration password to finish creating your BayPulse account.',
        heading: `Welcome to BayPulse, ${data.displayName}`,
        paragraphs: [
            'Open the link and enter the password you chose when you signed up. ' +
                'The link works once and expires in 24 hours.',
        ],
        details: [],
        action: { label: 'Confirm email address', url: data.verifyUrl },
        footnote:
            'If you did not sign up for BayPulse, ignore this email. ' +
            'No account is activated without this link.',
    });
