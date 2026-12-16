import { ApiError } from '../../lib/apiClient';
import type { components } from '../../lib/apiSchema';

export type Appointment = components['schemas']['Appointment'];
export type AppointmentEvent = components['schemas']['AppointmentEvent'];
export type Departure = components['schemas']['Departure'];
export type CarrierSummary = components['schemas']['CarrierSummary'];
export type WalkInBody = components['schemas']['CreateWalkInRequest'];
export type AppointmentStatus = Appointment['status'];
export type EventType = AppointmentEvent['eventType'];

export type NextStep = 'check-in' | 'at-door' | 'complete';

export type YardAction =
    | { kind: 'check-in' }
    | { kind: 'at-door' }
    | { kind: 'complete' }
    | { kind: 'move'; dockDoorId: string }
    | { kind: 'pallets'; palletCount: number }
    | { kind: 'cancel'; reason: string | null }
    | { kind: 'waive-fee'; reason: string };

export const APPOINTMENT_STATUSES: AppointmentStatus[] = [
    'CONFIRMED',
    'CHECKED_IN',
    'AT_DOOR',
    'COMPLETED',
    'CANCELLED',
    'NO_SHOW',
];

export const NEXT_STEP_LABELS: Record<NextStep, string> = {
    'check-in': 'Check in',
    'at-door': 'Mark at door',
    complete: 'Complete departure',
};

export const ACTION_DONE_MESSAGES: Record<YardAction['kind'], string> = {
    'check-in': 'Checked in at the gate.',
    'at-door': 'Marked at the door.',
    complete: 'Departure recorded.',
    move: 'Moved to the new door.',
    pallets: 'Pallet count updated.',
    cancel: 'Appointment cancelled.',
    'waive-fee': 'Fee waived with a reversing journal.',
};

export const EVENT_LABELS: Record<EventType, string> = {
    CONFIRMED: 'Booked',
    CHECKED_IN: 'Checked in at the gate',
    AT_DOOR: 'Docked at the door',
    COMPLETED: 'Departed',
    CANCELLED: 'Cancelled',
    NO_SHOW: 'Marked no-show',
    RESCHEDULED: 'Rescheduled',
    DOOR_CHANGED: 'Moved to another door',
    PALLETS_UPDATED: 'Pallet count corrected',
    PAYMENT_CAPTURED: 'Payment captured',
    FEE_WAIVED: 'Fee waived',
};

// Mirrors the server's state machine: each open status has exactly one forward step
export function nextStepFor(status: AppointmentStatus): NextStep | null {
    switch (status) {
        case 'CONFIRMED':
            return 'check-in';
        case 'CHECKED_IN':
            return 'at-door';
        case 'AT_DOOR':
            return 'complete';
        default:
            return null;
    }
}

// Moves and pallet fixes are allowed until the truck leaves (the API's assertOpen)
export function isOpenStatus(status: AppointmentStatus): boolean {
    return status === 'CONFIRMED' || status === 'CHECKED_IN' || status === 'AT_DOOR';
}

// An operator may cancel until the truck docks; an operator cancel never charges the carrier
export function canCancelStatus(status: AppointmentStatus): boolean {
    return status === 'CONFIRMED' || status === 'CHECKED_IN';
}

// Only no-shows and carrier late cancels carry a fee; the API answers 409 when there is none
export function canWaiveFeeStatus(status: AppointmentStatus): boolean {
    return status === 'NO_SHOW' || status === 'CANCELLED';
}

const PALLET_PATTERN = /^\d{1,2}$/;
// Printable ASCII, 1-40 characters: the same rule the API applies to load references
const LOAD_REFERENCE_PATTERN = /^[\x20-\x7E]{1,40}$/;

export function palletCountError(palletText: string): string | undefined {
    const trimmed = palletText.trim();
    const pallets = Number(trimmed);

    if (!PALLET_PATTERN.test(trimmed) || pallets < 1 || pallets > 99) {
        return 'Enter a whole number from 1 to 99.';
    }

    return undefined;
}

export function loadReferenceError(loadReference: string): string | undefined {
    if (!LOAD_REFERENCE_PATTERN.test(loadReference.trim())) {
        return 'Use 1 to 40 printable characters.';
    }

    return undefined;
}

/**
 * Idempotency-Key lifecycle for book, reschedule and walk-in dialogs. A 4xx is the server's final,
 * stored answer for this key: sending the same key again would only replay it, so the dialog makes a
 * new key. Network errors, 5xx, 401, 429 and the two idempotency conflicts leave the outcome unknown,
 * so those keep the key for a safe retry.
 */
export function isFinalIdempotentAnswer(error: unknown): boolean {
    if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500) {
        return false;
    }

    const code: string = error.code;
    const outcomeUnknown = code === 'REQUEST_IN_PROGRESS' || code === 'IDEMPOTENCY_KEY_REUSED';

    return !outcomeUnknown && error.status !== 401 && error.status !== 429;
}

/** Audit reasons follow the API rule: 3 to 200 characters after trimming. */
export function reasonError(reason: string, isRequired: boolean): string | undefined {
    const trimmed = reason.trim();

    if (trimmed.length === 0) {
        return isRequired ? 'Enter a reason of at least 3 characters.' : undefined;
    }

    if (trimmed.length < 3 || trimmed.length > 200) {
        return 'Use 3 to 200 characters.';
    }

    return undefined;
}
