// Runtime list so the OpenAPI error schema documents exactly the codes the API can emit.
export const ERROR_CODES = [
    'VALIDATION_FAILED',
    'UNAUTHENTICATED',
    'REFRESH_TOKEN_REUSED',
    'PRO_PLAN_REQUIRED',
    'PLAN_LIMIT_REACHED',
    'FORBIDDEN',
    'ORG_SUSPENDED',
    'NOT_FOUND',
    'STATEMENT_NOT_FOUND',
    'SLOT_UNAVAILABLE',
    'DOOR_OCCUPIED',
    'INVALID_STATE',
    'GRACE_PERIOD_ENDED',
    'DAILY_CAP_REACHED',
    'REQUEST_IN_PROGRESS',
    'NOTHING_DUE',
    'BALANCE_CHANGED',
    'PAYLOAD_TOO_LARGE',
    'IDEMPOTENCY_KEY_REUSED',
    'OUTSIDE_BOOKING_HORIZON',
    'OUTSIDE_OPERATING_HOURS',
    'BOOKING_NOTICE_TOO_SHORT',
    'INSIDE_LATE_CANCEL_WINDOW',
    'RATE_LIMITED',
    'LEDGER_IMBALANCE',
    'IMMUTABLE_RECORD',
    'INTERNAL',
    'DEPENDENCY_UNAVAILABLE',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class AppError extends Error {
    readonly code: ErrorCode;
    readonly statusCode: number;
    readonly details?: unknown;

    constructor(code: ErrorCode, message: string, statusCode: number, details?: unknown) {
        super(message);
        this.name = 'AppError';
        this.code = code;
        this.statusCode = statusCode;
        this.details = details;
    }
}

export const resourceNotFound = (): AppError =>
    new AppError('NOT_FOUND', 'Resource not found', 404);
