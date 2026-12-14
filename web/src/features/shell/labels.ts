import type { Organization, UserRole } from '../../lib/apiClient';

export const ROLE_LABELS: Record<UserRole, string> = {
    OPERATOR_ADMIN: 'Operator admin',
    GATE_CLERK: 'Gate clerk',
    CARRIER_DISPATCHER: 'Carrier dispatcher',
    PLATFORM_ADMIN: 'Platform admin',
};

export const ORGANIZATION_TYPE_LABELS: Record<Organization['type'], string> = {
    OPERATOR: 'Operator',
    CARRIER: 'Carrier',
};

export const ROLE_NEXT_STEPS: Record<UserRole, string> = {
    OPERATOR_ADMIN:
        'Next: add your facility and dock doors, then share its booking code with your carriers.',
    GATE_CLERK: 'Open the Live Yard Board to follow every door and the yard queue in real time.',
    CARRIER_DISPATCHER:
        'Next: look up a facility by its booking code and book your first dock appointment.',
    PLATFORM_ADMIN: 'Review every organization on BayPulse and suspend or reactivate access.',
};
