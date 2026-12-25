import { AppError, type ErrorCode } from './app-error.js';

export const SqlState = {
    UNIQUE_VIOLATION: '23505',
    CHECK_VIOLATION: '23514',
    EXCLUSION_VIOLATION: '23P01',
    INSUFFICIENT_PRIVILEGE: '42501',
    SERIALIZATION_FAILURE: '40001',
    DEADLOCK_DETECTED: '40P01',
    LOCK_NOT_AVAILABLE: '55P03',
    QUERY_CANCELED: '57014',
    TOO_MANY_CONNECTIONS: '53300',
    ADMIN_SHUTDOWN: '57P01',
    LEDGER_IMBALANCE: 'BP001',
    IMMUTABLE_RECORD: 'BP002',
} as const;

export interface DatabaseErrorInfo {
    sqlState?: string;
    constraint?: string;
    kind?: string;
}

interface ErrorRule {
    code: ErrorCode;
    statusCode: number;
    message: string;
}

interface ConstraintRule extends ErrorRule {
    sqlState: string;
    constraint: string;
}

type ErrorShape = Record<string, unknown>;

const SQLSTATE_FORMAT = /^[0-9A-Z]{5}$/;
const CONSTRAINT_NAME = /constraint "([^"]+)"/;

const CONSTRAINT_RULES: readonly ConstraintRule[] = [
    {
        sqlState: SqlState.EXCLUSION_VIOLATION,
        constraint: 'appointments_no_overlap_per_door',
        code: 'SLOT_UNAVAILABLE',
        statusCode: 409,
        message: 'That slot is no longer free at this door',
    },
    {
        sqlState: SqlState.UNIQUE_VIOLATION,
        constraint: 'one_truck_at_each_door',
        code: 'DOOR_OCCUPIED',
        statusCode: 409,
        message: 'Another truck is already at this door',
    },
    {
        sqlState: SqlState.UNIQUE_VIOLATION,
        constraint: 'appointment_events_lifecycle_once',
        code: 'INVALID_STATE',
        statusCode: 409,
        message: 'This step was already recorded for the appointment',
    },
    {
        sqlState: SqlState.UNIQUE_VIOLATION,
        constraint: 'dock_doors_facility_id_code_key',
        code: 'INVALID_STATE',
        statusCode: 409,
        message: 'Another door of this facility already uses this code',
    },
];

const STATE_RULES: Record<string, ErrorRule | undefined> = {
    [SqlState.CHECK_VIOLATION]: {
        code: 'VALIDATION_FAILED',
        statusCode: 422,
        message: 'The request breaks a data rule',
    },
    [SqlState.LEDGER_IMBALANCE]: {
        code: 'LEDGER_IMBALANCE',
        statusCode: 500,
        message: 'Ledger journal is unbalanced',
    },
    [SqlState.IMMUTABLE_RECORD]: {
        code: 'IMMUTABLE_RECORD',
        statusCode: 500,
        message: 'Audit records are append-only',
    },
};

const RETRYABLE_STATES: Set<string> = new Set([
    SqlState.DEADLOCK_DETECTED,
    SqlState.SERIALIZATION_FAILURE,
]);

// Contention, timeouts and lost connections are transient, so the client may retry the request.
const UNAVAILABLE_STATES: Set<string> = new Set([
    SqlState.DEADLOCK_DETECTED,
    SqlState.SERIALIZATION_FAILURE,
    SqlState.LOCK_NOT_AVAILABLE,
    SqlState.QUERY_CANCELED,
    SqlState.TOO_MANY_CONNECTIONS,
    SqlState.ADMIN_SHUTDOWN,
]);

const UNAVAILABLE_KINDS: Set<string> = new Set([
    'DatabaseNotReachable',
    'ConnectionClosed',
    'SocketTimeout',
]);

// Prisma gave up waiting: no pooled connection in time (P2024), or an interactive transaction
// that could not start or outlived its limit (P2028).
const WAIT_TIMEOUT_CODES: Set<string> = new Set(['P2024', 'P2028']);

// pg-pool raises plain Errors with no code, so the message is the only thing to match on.
const POOL_TIMEOUT_MESSAGES: readonly string[] = [
    'timeout exceeded when trying to connect',
    'Connection terminated due to connection timeout',
];

const isObject = (value: unknown): value is ErrorShape =>
    typeof value === 'object' && value !== null;

const asString = (value: unknown): string | undefined =>
    typeof value === 'string' ? value : undefined;

const constraintFromMessage = (message: string | undefined): string | undefined =>
    message === undefined ? undefined : CONSTRAINT_NAME.exec(message)?.[1];

// Prisma 7 surfaces driver errors in two shapes: wrapped in a known request error for a failed
// statement (meta.driverAdapterError), and bare when COMMIT fails on a deferred trigger.
const getAdapterCause = (error: ErrorShape): ErrorShape | undefined => {
    if (error.name === 'DriverAdapterError' && isObject(error.cause)) {
        return error.cause;
    }

    const wrapped = isObject(error.meta) ? error.meta.driverAdapterError : undefined;

    return isObject(wrapped) && isObject(wrapped.cause) ? wrapped.cause : undefined;
};

const readAdapterCause = (cause: ErrorShape): DatabaseErrorInfo => {
    const sqlState = asString(cause.originalCode) ?? asString(cause.code);
    const index = isObject(cause.constraint) ? asString(cause.constraint.index) : undefined;
    const message = asString(cause.originalMessage) ?? asString(cause.message);

    return {
        sqlState,
        kind: asString(cause.kind),
        constraint: index ?? constraintFromMessage(message),
    };
};

// node-postgres DatabaseError, raised by code that queries the pool directly.
const readPgError = (error: ErrorShape): DatabaseErrorInfo | undefined => {
    const code = asString(error.code);

    if (code === undefined || !SQLSTATE_FORMAT.test(code) || typeof error.severity !== 'string') {
        return undefined;
    }

    const constraint = asString(error.constraint) ?? constraintFromMessage(asString(error.message));

    return { sqlState: code, constraint };
};

const isTransient = (info: DatabaseErrorInfo): boolean =>
    UNAVAILABLE_STATES.has(info.sqlState ?? '') || UNAVAILABLE_KINDS.has(info.kind ?? '');

/** The request never got its turn on a connection, so PostgreSQL has no SQLSTATE to report. */
const isWaitTimeout = (error: unknown): boolean => {
    if (!(error instanceof Error)) {
        return false;
    }

    if ('code' in error && typeof error.code === 'string' && WAIT_TIMEOUT_CODES.has(error.code)) {
        return true;
    }

    return POOL_TIMEOUT_MESSAGES.some((message) => error.message.includes(message));
};

const databaseBusy = (): AppError => {
    return new AppError('DEPENDENCY_UNAVAILABLE', 'Database is busy, retry shortly', 503);
};

export const readDatabaseError = (error: unknown): DatabaseErrorInfo | undefined => {
    if (!isObject(error)) {
        return undefined;
    }

    const cause = getAdapterCause(error);

    return cause ? readAdapterCause(cause) : readPgError(error);
};

export const isRetryableTransactionError = (error: unknown): boolean => {
    const sqlState = readDatabaseError(error)?.sqlState;

    return sqlState !== undefined && RETRYABLE_STATES.has(sqlState);
};

export const mapDatabaseError = (error: unknown): AppError | undefined => {
    const info = readDatabaseError(error);

    if (!info) {
        return isWaitTimeout(error) ? databaseBusy() : undefined;
    }

    const { sqlState, constraint } = info;
    const constraintRule = CONSTRAINT_RULES.find(
        (rule) => rule.sqlState === sqlState && rule.constraint === constraint,
    );

    if (constraintRule) {
        return new AppError(constraintRule.code, constraintRule.message, constraintRule.statusCode);
    }

    const stateRule = sqlState === undefined ? undefined : STATE_RULES[sqlState];

    if (stateRule) {
        const details = sqlState === SqlState.CHECK_VIOLATION ? { constraint } : undefined;
        return new AppError(stateRule.code, stateRule.message, stateRule.statusCode, details);
    }

    if (isTransient(info)) {
        return databaseBusy();
    }

    return undefined;
};
