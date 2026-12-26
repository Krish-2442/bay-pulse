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
        case 'DAILY_CAP_REACHED':
            return {
                title: 'The facility is fully booked for that day.',
                detail: 'Pick another day; the daily limit counts every booking that day.',
            };
        case 'BOOKING_NOTICE_TOO_SHORT':
            return {
                title: 'That slot starts too soon.',
                detail: 'Bookings need at least 30 minutes of notice. Pick a later slot.',
            };
        case 'OUTSIDE_BOOKING_HORIZON':
            return {
                title: 'That day is outside the booking window.',
                detail: 'Pick a day between today and the last bookable date shown above.',
            };
        case 'OUTSIDE_OPERATING_HOURS':
            return {
                title: 'That time is outside the facility opening hours.',
                detail: error.message,
            };
        case 'INSIDE_LATE_CANCEL_WINDOW':
            return {
                title: 'Too close to the start to reschedule.',
                detail: 'The late-cancel window has opened. You can still cancel, but a late-cancel fee applies.',
            };
        case 'INVALID_STATE':
            // Carrier cancel after the grace period: the booking now closes as a no-show
            if (error.reason === 'GRACE_PERIOD_ENDED') {
                return {
                    title: 'The grace period has ended.',
                    detail: 'This booking can no longer be cancelled; the no-show check will close it.',
                };
            }

            return {
                title: 'This step no longer applies.',
                detail: `${error.message}. The details below now show the current state.`,
            };
        case 'REQUEST_IN_PROGRESS':
            return {
                title: 'The first attempt is still running.',
                detail: 'Wait a second and press the button again; it will not create a second booking.',
            };
        case 'IDEMPOTENCY_KEY_REUSED':
            return {
                title: 'This request may already have gone through.',
                detail: 'Close this dialog and look for the booking in the list before trying again.',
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
