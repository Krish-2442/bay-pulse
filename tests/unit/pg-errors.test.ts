import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { errorHandler } from '../../src/http/error-handler.js';
import { requestId } from '../../src/http/request-id.js';
import {
    isRetryableTransactionError,
    mapDatabaseError,
    readDatabaseError,
} from '../../src/shared/pg-errors.js';

type Cause = Record<string, unknown>;

// Error shapes produced by @prisma/adapter-pg 7.10.1 and the Prisma 7 client runtime.
const adapterError = (cause: Cause): Error =>
    Object.assign(new Error(String(cause.originalMessage ?? cause.kind)), {
        name: 'DriverAdapterError',
        cause,
    });

const knownRequestError = (code: string, cause: Cause): Error =>
    Object.assign(new Error('Prisma request failed'), {
        name: 'PrismaClientKnownRequestError',
        code,
        meta: { driverAdapterError: adapterError(cause) },
    });

const pgError = (code: string, message: string, constraint?: string): Error =>
    Object.assign(new Error(message), { code, severity: 'ERROR', constraint });

const overlap = knownRequestError('P2010', {
    kind: 'postgres',
    code: '23P01',
    originalCode: '23P01',
    originalMessage:
        'conflicting key value violates exclusion constraint "appointments_no_overlap_per_door"',
});

const occupiedDoor = knownRequestError('P2002', {
    kind: 'UniqueConstraintViolation',
    constraint: { index: 'one_truck_at_each_door' },
    originalCode: '23505',
    originalMessage: 'duplicate key value violates unique constraint "one_truck_at_each_door"',
});

const deadlock = knownRequestError('P2034', {
    kind: 'TransactionWriteConflict',
    originalCode: '40P01',
    originalMessage: 'deadlock detected',
});

const prismaError = (code: string, message: string): Error =>
    Object.assign(new Error(message), { name: 'PrismaClientKnownRequestError', code, meta: {} });

// None of these reached PostgreSQL, so they carry no SQLSTATE.
const WAIT_TIMEOUTS = [
    {
        name: 'P2024, no pooled connection in time',
        error: prismaError(
            'P2024',
            'Timed out fetching a new connection from the connection pool.',
        ),
    },
    {
        name: 'P2028, transaction could not start',
        error: prismaError(
            'P2028',
            'Transaction API error: Unable to start a transaction in the given time.',
        ),
    },
    {
        name: 'P2028, transaction outlived its limit',
        error: prismaError(
            'P2028',
            'Transaction API error: A query cannot be executed on an expired transaction.',
        ),
    },
    {
        name: 'a full pg pool',
        error: new Error('timeout exceeded when trying to connect'),
    },
    {
        name: 'a pg connection that never opened',
        error: new Error('Connection terminated due to connection timeout'),
    },
];

describe('readDatabaseError', () => {
    it('reads the SQLSTATE and constraint from a wrapped statement error', () => {
        expect(readDatabaseError(overlap)).toEqual({
            sqlState: '23P01',
            kind: 'postgres',
            constraint: 'appointments_no_overlap_per_door',
        });
    });

    it('reads a bare adapter error, the shape a failed COMMIT produces', () => {
        const commitFailure = adapterError({
            kind: 'postgres',
            code: 'BP001',
            originalCode: 'BP001',
            originalMessage: 'journal 0193a1f2 is unbalanced by 50000 paise',
        });

        expect(readDatabaseError(commitFailure)).toMatchObject({ sqlState: 'BP001' });
    });

    it('reads node-postgres errors raised by direct pool queries', () => {
        const error = pgError('42501', 'permission denied for table ledger_entries');

        expect(readDatabaseError(error)).toMatchObject({ sqlState: '42501' });
    });

    it('ignores errors that did not come from the database', () => {
        expect(readDatabaseError(new Error('boom'))).toBeUndefined();
        expect(readDatabaseError(pgError('ECONNREFUSED', 'connect failed'))).toBeUndefined();
        expect(readDatabaseError('not an error')).toBeUndefined();
    });
});

describe('isRetryableTransactionError', () => {
    it('retries only deadlocks and serialization failures', () => {
        const serialization = knownRequestError('P2010', {
            kind: 'TransactionWriteConflict',
            originalCode: '40001',
        });

        expect(isRetryableTransactionError(deadlock)).toBe(true);
        expect(isRetryableTransactionError(serialization)).toBe(true);
        expect(isRetryableTransactionError(overlap)).toBe(false);
        expect(isRetryableTransactionError(new Error('boom'))).toBe(false);
    });
});

describe('mapDatabaseError', () => {
    it('maps the two concurrency guards to their 409 codes', () => {
        expect(mapDatabaseError(overlap)).toMatchObject({
            code: 'SLOT_UNAVAILABLE',
            statusCode: 409,
        });
        expect(mapDatabaseError(occupiedDoor)).toMatchObject({
            code: 'DOOR_OCCUPIED',
            statusCode: 409,
        });
    });

    it('maps CHECK violations to 422 and names the broken rule', () => {
        const error = pgError(
            '23514',
            'new row for relation "appointments" violates check constraint "appointments_pallet_count_check"',
        );

        expect(mapDatabaseError(error)).toMatchObject({
            code: 'VALIDATION_FAILED',
            statusCode: 422,
            details: { constraint: 'appointments_pallet_count_check' },
        });
    });

    it('maps ledger and audit trigger failures to 500', () => {
        const imbalance = adapterError({ kind: 'postgres', originalCode: 'BP001' });
        const mutation = pgError('BP002', 'UPDATE on ledger_entries is not allowed');

        expect(mapDatabaseError(imbalance)).toMatchObject({
            code: 'LEDGER_IMBALANCE',
            statusCode: 500,
        });
        expect(mapDatabaseError(mutation)).toMatchObject({
            code: 'IMMUTABLE_RECORD',
            statusCode: 500,
        });
    });

    it('maps contention, timeouts and lost connections to 503', () => {
        const lockTimeout = pgError('55P03', 'canceling statement due to lock timeout');
        const statementTimeout = pgError('57014', 'canceling statement due to statement timeout');
        const unreachable = adapterError({ kind: 'DatabaseNotReachable', host: 'localhost' });

        for (const error of [deadlock, lockTimeout, statementTimeout, unreachable]) {
            expect(mapDatabaseError(error)).toMatchObject({
                code: 'DEPENDENCY_UNAVAILABLE',
                statusCode: 503,
            });
        }
    });

    it.each(WAIT_TIMEOUTS)('maps $name to 503 without retrying it', ({ error }) => {
        expect(mapDatabaseError(error)).toMatchObject({
            code: 'DEPENDENCY_UNAVAILABLE',
            statusCode: 503,
        });
        // Trying again at once would only join the same queue; the client decides when to retry.
        expect(isRetryableTransactionError(error)).toBe(false);
    });

    it('leaves unrelated constraint and application errors to the caller', () => {
        const duplicateEmail = pgError(
            '23505',
            'duplicate key value violates unique constraint "users_email_key"',
            'users_email_key',
        );

        expect(mapDatabaseError(duplicateEmail)).toBeUndefined();
        expect(mapDatabaseError(prismaError('P2025', 'Record not found'))).toBeUndefined();
        expect(mapDatabaseError(new Error('boom'))).toBeUndefined();
    });
});

describe('error handler', () => {
    it.each(WAIT_TIMEOUTS)('answers 503 and hides the detail for $name', async ({ error }) => {
        const app = express();
        app.use(requestId);
        app.get('/appointments', () => {
            throw error;
        });
        app.use(errorHandler);

        const response = await request(app)
            .get('/appointments')
            .set('X-Request-ID', 'wait-test-0001');

        expect(response.status).toBe(503);
        expect(response.body).toEqual({
            success: false,
            error: {
                code: 'DEPENDENCY_UNAVAILABLE',
                message: 'Database is busy, retry shortly',
                requestId: 'wait-test-0001',
            },
        });
    });

    it('answers a database conflict with the standard error envelope', async () => {
        const app = express();
        app.use(requestId);
        app.post('/appointments', () => {
            throw overlap;
        });
        app.use(errorHandler);

        const response = await request(app)
            .post('/appointments')
            .set('X-Request-ID', 'race-test-0001');

        expect(response.status).toBe(409);
        expect(response.body).toEqual({
            success: false,
            error: {
                code: 'SLOT_UNAVAILABLE',
                message: 'That slot is no longer free at this door',
                requestId: 'race-test-0001',
            },
        });
    });
});
