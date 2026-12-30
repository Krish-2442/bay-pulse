import { setTimeout as sleep } from 'node:timers/promises';

import { env } from '../../config/env.js';
import { Prisma } from '../../generated/prisma/client.js';
import { createLogger } from '../../shared/logger.js';
import { isRetryableTransactionError, readDatabaseError } from '../../shared/pg-errors.js';
import { prisma } from './prisma-client.js';

export type Tx = Prisma.TransactionClient;

// Always lock tables in this order (and rows by id) so two transactions can't deadlock
export const LOCK_ORDER = [
    'organizations',
    'facilities',
    'dock_doors',
    'appointments',
    'payments',
    'subscriptions',
] as const;

export type LockTable = (typeof LOCK_ORDER)[number];

export type LockRows = (table: LockTable, ids: readonly string[]) => Promise<string[]>;

const MAX_RETRIES = 3;

const TRANSACTION_OPTIONS = {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    // maxWait also covers opening the connection, which a sleeping serverless database delays.
    maxWait: env.DATABASE_CONNECT_TIMEOUT_MS,
    timeout: 5_000,
};

const logger = createLogger('db');

const RETRY_JITTER_MIN_MS = 10;
const RETRY_JITTER_MAX_MS = 50;

const retryDelayMs = (): number =>
    RETRY_JITTER_MIN_MS +
    Math.floor(Math.random() * (RETRY_JITTER_MAX_MS - RETRY_JITTER_MIN_MS + 1));

const createRowLocker = (tx: Tx): LockRows => {
    let lockedTier = -1;

    return async (table, ids) => {
        const tier = LOCK_ORDER.indexOf(table);

        if (tier <= lockedTier) {
            const held = LOCK_ORDER[lockedTier];
            throw new Error(`Lock order violation: ${table} requested after ${held}`);
        }

        if (ids.length === 0) {
            return [];
        }

        lockedTier = tier;

        // ORDER BY id makes Postgres lock rows in deterministic id order
        const rows = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM ${Prisma.raw(table)}
            WHERE id = ANY(${[...ids]}::uuid[])
            ORDER BY id
            FOR UPDATE
        `;

        return rows.map((row) => row.id);
    };
};

// The callback may run more than once, so it must not call external services or publish events.
export const withTx = async <T>(work: (tx: Tx, lock: LockRows) => Promise<T>): Promise<T> => {
    // Loop exits via return, throw, or retry limit below
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await prisma.$transaction(
                (tx) => work(tx, createRowLocker(tx)),
                TRANSACTION_OPTIONS,
            );
        } catch (error) {
            if (attempt > MAX_RETRIES || !isRetryableTransactionError(error)) {
                throw error;
            }

            logger.warn(
                { sqlState: readDatabaseError(error)?.sqlState, attempt },
                'Retrying transaction after a deadlock or serialization failure',
            );
            await sleep(retryDelayMs());
        }
    }
};
