import { ApiErrorAlert, FormAlert } from '../../components/FormAlert';
import { ApiError } from '../../lib/apiClient';
import { formatLocalTime } from '../yard-board/facilityTime';

interface ActionErrorAlertProps {
    error: unknown;
    timeZone: string;
}

interface FriendlyError {
    title: string;
    detail: string;
}

function readGraceEndedAt(details: unknown): string | null {
    if (typeof details !== 'object' || details === null) {
        return null;
    }

    const value = (details as { graceEndedAt?: unknown }).graceEndedAt;
    return typeof value === 'string' ? value : null;
}

// Conflict codes become plain next steps for the gate; anything else shows the server's own message
function friendlyErrorFor(error: ApiError, timeZone: string): FriendlyError | null {
    const code: string = error.code;

    switch (code) {
        case 'DOOR_OCCUPIED':
            return {
                title: 'Another truck is already at this door.',
                detail: 'Complete or move that truck first, or move this appointment to a free door.',
            };
        case 'GRACE_PERIOD_ENDED': {
            const endedAt = readGraceEndedAt(error.details);
            const when = endedAt === null ? '' : ` at ${formatLocalTime(endedAt, timeZone)}`;
            return {
                title: 'Too late to check in.',
                detail: `The grace period ended${when}. The no-show check closes this booking; book the truck again as a walk-in.`,
            };
        }
        case 'SLOT_UNAVAILABLE':
            return {
                title: 'No matching door is free for this time.',
                detail: error.message,
            };
        case 'INVALID_STATE':
            return {
                title: 'This step no longer applies.',
                detail: `${error.message} The details below now show the current state.`,
            };
        case 'REQUEST_IN_PROGRESS':
            return {
                title: 'The first attempt is still running.',
                detail: 'Wait a second and press the button again; it will not create a second booking.',
            };
        case 'IDEMPOTENCY_KEY_REUSED':
            return {
                title: 'This walk-in may already be checked in.',
                detail: 'Close this dialog and look for it in the list before trying again.',
            };
        default:
            return null;
    }
}

export function ActionErrorAlert({ error, timeZone }: ActionErrorAlertProps) {
    if (!(error instanceof ApiError)) {
        return <ApiErrorAlert error={error} />;
    }

    const friendly = friendlyErrorFor(error, timeZone);

    if (friendly === null) {
        return <ApiErrorAlert error={error} />;
    }

    return (
        <FormAlert tone="danger" title={friendly.title} requestId={error.requestId}>
            {friendly.detail}
        </FormAlert>
    );
}
