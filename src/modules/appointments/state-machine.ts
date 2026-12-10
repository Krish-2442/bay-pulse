import { AppointmentStatus, UserRole } from '../../generated/prisma/enums.js';
import { AppError } from '../../shared/app-error.js';

// Every status an appointment may move to next. COMPLETED, CANCELLED and NO_SHOW are final.
const NEXT_STATUSES: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
    [AppointmentStatus.CONFIRMED]: [
        AppointmentStatus.CHECKED_IN,
        AppointmentStatus.CANCELLED,
        AppointmentStatus.NO_SHOW,
    ],
    [AppointmentStatus.CHECKED_IN]: [AppointmentStatus.AT_DOOR, AppointmentStatus.CANCELLED],
    [AppointmentStatus.AT_DOOR]: [AppointmentStatus.COMPLETED],
    [AppointmentStatus.COMPLETED]: [],
    [AppointmentStatus.CANCELLED]: [],
    [AppointmentStatus.NO_SHOW]: [],
};

export const canTransition = (from: AppointmentStatus, to: AppointmentStatus): boolean => {
    return NEXT_STATUSES[from].includes(to);
};

/** 409 that tells the client the status it actually found. */
export const invalidState = (status: AppointmentStatus, reason?: string): AppError => {
    const message = `The appointment is ${status} and cannot be changed this way`;
    return new AppError('INVALID_STATE', message, 409, { status, reason });
};

/** Only a confirmed booking can move; a truck in the yard is moved between doors instead. */
export const assertCanReschedule = (status: AppointmentStatus): void => {
    if (status !== AppointmentStatus.CONFIRMED) {
        throw invalidState(status);
    }
};

/** Carriers cancel only before the truck arrives; operators may also cancel a checked-in truck. */
export const assertCanCancel = (status: AppointmentStatus, role: UserRole | null): void => {
    if (!canTransition(status, AppointmentStatus.CANCELLED)) {
        throw invalidState(status);
    }

    if (role === UserRole.CARRIER_DISPATCHER && status !== AppointmentStatus.CONFIRMED) {
        throw invalidState(status);
    }
};

/** Yard steps move one status forward along the lifecycle, never sideways or back. */
export const assertTransition = (from: AppointmentStatus, to: AppointmentStatus): void => {
    if (!canTransition(from, to)) {
        throw invalidState(from);
    }
};

/** Door moves and pallet corrections apply only until the truck has left or been written off. */
export const assertOpen = (status: AppointmentStatus): void => {
    if (NEXT_STATUSES[status].length === 0) {
        throw invalidState(status);
    }
};
