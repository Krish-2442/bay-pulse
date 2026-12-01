import { setTimeout as sleep } from 'node:timers/promises';

import { Prisma } from '../../generated/prisma/client.js';
import { createLogger } from '../../shared/logger.js';
import { isRetryableTransactionError, readDatabaseError } from '../../shared/pg-errors.js';
import { prisma } from './prisma-client.js';

export type Tx = Prisma.TransactionClient;

// Global lock order: each transaction locks these tiers left to right, every tier at most once and
// in id order, so two transactions can never wait on each other in a cycle.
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
    maxWait: 2_000,
    timeout: 5_000,
};

const logger = createLogger('db');

const retryDelayMs = (): number => 10 + Math.floor(Math.random() * 41);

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

        // The sort runs below the row-lock step, so rows are locked in id order.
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
