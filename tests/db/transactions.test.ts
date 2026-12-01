import { beforeAll, describe, expect, it } from 'vitest';

import { Prisma } from '../../src/generated/prisma/client.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { withTx, type Tx } from '../../src/infra/db/tx.js';
import { newId } from '../../src/shared/ids.js';
import { mapDatabaseError, readDatabaseError, SqlState } from '../../src/shared/pg-errors.js';
import { createYard, failureOf, type Yard } from '../helpers/db-fixtures.js';

// DO blocks take no bind parameters; the SQLSTATE always comes from the SqlState constants.
const raiseSqlState = (tx: Tx, sqlState: string) =>
    tx.$executeRaw`DO $$ BEGIN RAISE EXCEPTION 'simulated' USING ERRCODE = '${Prisma.raw(sqlState)}'; END $$`;

const createCarrier = (tx: Tx, id: string) =>
    tx.organization.create({ data: { id, type: 'CARRIER', name: 'Western Ghats Haulage' } });

// Deliberately bypasses the lock helper so a test can lock rows in a deadlock-prone order.
const lockDoorUnordered = (tx: Tx, doorId: string) =>
    tx.$queryRaw`SELECT id FROM dock_doors WHERE id = ${doorId}::uuid FOR UPDATE`;

let yard: Yard;

beforeAll(async () => {
    yard = await createYard();
});

describe('withTx', () => {
    it('commits on success and rolls everything back when the callback throws', async () => {
        const kept = newId();
        const discarded = newId();

        await withTx((tx) => createCarrier(tx, kept));
        const error = await failureOf(
            withTx(async (tx) => {
                await createCarrier(tx, discarded);
                throw new Error('business rule failed');
            }),
        );

        const survivors = await prisma.organization.count({
            where: { id: { in: [kept, discarded] } },
        });
        expect(error).toMatchObject({ message: 'business rule failed' });
        expect(survivors).toBe(1);
    });

    it('retries a deadlock victim and commits its work exactly once', async () => {
        const id = newId();
        let runs = 0;

        await withTx(async (tx) => {
            runs += 1;
            // Same primary key on every run: a leaked first attempt would collide here.
            await createCarrier(tx, id);

            if (runs === 1) {
                await raiseSqlState(tx, SqlState.DEADLOCK_DETECTED);
            }
        });

        expect(runs).toBe(2);
        expect(await prisma.organization.count({ where: { id } })).toBe(1);
    });

    it('gives up after three retries and maps the failure to 503', async () => {
        let runs = 0;

        const error = await failureOf(
            withTx(async (tx) => {
                runs += 1;
                await raiseSqlState(tx, SqlState.SERIALIZATION_FAILURE);
            }),
        );

        expect(runs).toBe(4);
        expect(mapDatabaseError(error)).toMatchObject({
            code: 'DEPENDENCY_UNAVAILABLE',
            statusCode: 503,
        });
    });

    it('never retries an error that is not transient', async () => {
        let runs = 0;

        const error = await failureOf(
            withTx(async (tx) => {
                runs += 1;
                await raiseSqlState(tx, SqlState.CHECK_VIOLATION);
            }),
        );

        expect(runs).toBe(1);
        expect(readDatabaseError(error)?.sqlState).toBe(SqlState.CHECK_VIOLATION);
    });

    it('recovers when PostgreSQL breaks a real deadlock between two transactions', async () => {
        const [doorA, doorB] = yard.doorIds;
        const leftHolds = Promise.withResolvers<boolean>();
        const rightHolds = Promise.withResolvers<boolean>();
        let leftRuns = 0;
        let rightRuns = 0;

        // First attempts wait for each other, so each holds one door and requests the other.
        const left = withTx(async (tx) => {
            leftRuns += 1;
            await lockDoorUnordered(tx, doorA);

            if (leftRuns === 1) {
                leftHolds.resolve(true);
                await rightHolds.promise;
            }

            await lockDoorUnordered(tx, doorB);
        });

        const right = withTx(async (tx) => {
            rightRuns += 1;
            await lockDoorUnordered(tx, doorB);

            if (rightRuns === 1) {
                rightHolds.resolve(true);
                await leftHolds.promise;
            }

            await lockDoorUnordered(tx, doorA);
        });

        await Promise.all([left, right]);

        // PostgreSQL aborts exactly one victim with 40P01; withTx replays it once.
        expect(leftRuns + rightRuns).toBe(3);
    });
});

describe('row locks', () => {
    it('locks rows in id order and returns only the rows that exist', async () => {
        const ascending = [...yard.doorIds].sort();
        const requested = [newId(), ...[...ascending].reverse()];

        const locked = await withTx((_tx, lock) => lock('dock_doors', requested));

        expect(locked).toEqual(ascending);
    });

    it('rejects a lock request that goes back down the global order', async () => {
        const error = await failureOf(
            withTx(async (_tx, lock) => {
                await lock('dock_doors', [yard.doorIds[0]]);
                await lock('facilities', [yard.facilityId]);
            }),
        );

        expect(error).toMatchObject({
            message: 'Lock order violation: facilities requested after dock_doors',
        });
    });

    it('serializes opposite-order requests without a single deadlock retry', async () => {
        const [doorA, doorB] = yard.doorIds;
        let runs = 0;

        await Promise.all(
            Array.from({ length: 8 }, (_, index) =>
                withTx(async (tx, lock) => {
                    runs += 1;
                    await lock('dock_doors', index % 2 === 0 ? [doorA, doorB] : [doorB, doorA]);
                    await tx.$executeRaw`SELECT pg_sleep(0.02)`;
                }),
            ),
        );

        expect(runs).toBe(8);
    });

    it('fails a lock wait that outlives lock_timeout with 503 and no retry', async () => {
        const held = Promise.withResolvers<boolean>();
        const release = Promise.withResolvers<boolean>();
        let contenderRuns = 0;

        const holder = withTx(async (_tx, lock) => {
            await lock('facilities', [yard.facilityId]);
            held.resolve(true);
            await release.promise;
        });

        await held.promise;

        const error = await failureOf(
            withTx(async (tx, lock) => {
                contenderRuns += 1;
                await tx.$executeRaw`SET LOCAL lock_timeout = '200ms'`;
                await lock('facilities', [yard.facilityId]);
            }),
        );

        release.resolve(true);
        await holder;

        expect(contenderRuns).toBe(1);
        expect(readDatabaseError(error)?.sqlState).toBe(SqlState.LOCK_NOT_AVAILABLE);
        expect(mapDatabaseError(error)).toMatchObject({
            code: 'DEPENDENCY_UNAVAILABLE',
            statusCode: 503,
        });
    });
});
