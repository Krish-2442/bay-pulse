import { renderContent, type RenderedEmail } from './layout.js';

export interface InvitationData {
    organizationName: string;
    inviterName: string;
    role: string;
    acceptUrl: string;
}

export interface InvitationMessage {
    template: 'invitation';
    to: string;
    data: InvitationData;
}

const roleLabel = (role: string): string => {
    switch (role) {
        case 'OPERATOR_ADMIN':
            return 'Operator admin';
        case 'GATE_CLERK':
            return 'Gate clerk';
        case 'CARRIER_DISPATCHER':
            return 'Carrier dispatcher';
        default:
            return role;
    }
};

export const renderInvitation = (data: InvitationData): RenderedEmail =>
    renderContent({
        subject: `${data.inviterName} invited you to join ${data.organizationName} on BayPulse`,
        preheader: `Join ${data.organizationName} as ${roleLabel(data.role)}.`,
        heading: `Join ${data.organizationName} on BayPulse`,
        paragraphs: [
            `${data.inviterName} invited you to join ${data.organizationName} ` +
                `as ${roleLabel(data.role)}.`,
            'Sign in with this email address to accept. ' +
                'The invitation works once and expires in 7 days.',
        ],
        details: [
            { label: 'Organization', value: data.organizationName },
            { label: 'Role', value: roleLabel(data.role) },
            { label: 'Invited by', value: data.inviterName },
        ],
        action: { label: 'Accept invitation', url: data.acceptUrl },
        footnote: 'If you were not expecting this invitation, you can ignore this email.',
    });
