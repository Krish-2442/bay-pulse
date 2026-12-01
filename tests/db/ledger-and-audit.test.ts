import { beforeAll, describe, expect, it } from 'vitest';

import type { EntryDirection, LedgerAccount } from '../../src/generated/prisma/enums.js';
import { pgPool } from '../../src/infra/db/pg-pool.js';
import { prisma } from '../../src/infra/db/prisma-client.js';
import { withTx, type Tx } from '../../src/infra/db/tx.js';
import { newId } from '../../src/shared/ids.js';
import { mapDatabaseError, readDatabaseError, SqlState } from '../../src/shared/pg-errors.js';
import { bookAppointment, createYard, failureOf, ownerPool } from '../helpers/db-fixtures.js';

const SLOT = new Date('2030-04-08T05:00:00.000Z');

const postLine = (
    tx: Tx,
    eventId: string,
    account: LedgerAccount,
    direction: EntryDirection,
    amountPaise: number,
) => tx.ledgerEntry.create({ data: { eventId, account, direction, amountPaise } });

const newAppointmentId = async (): Promise<string> => {
    const yard = await createYard();
    const appointment = await bookAppointment(yard, {
        dockDoorId: yard.doorIds[0],
        startsAt: SLOT,
    });
    return appointment.id;
};

describe('ledger_journal_must_balance (deferred to COMMIT)', () => {
    it('commits a netting journal posted across separate statements', async () => {
        const appointmentId = await newAppointmentId();
        const eventId = newId();

        await withTx(async (tx) => {
            await tx.appointmentEvent.create({
                data: { id: eventId, appointmentId, eventType: 'COMPLETED' },
            });
            // Lumper charge and detention credit net on one COMPLETED journal (rule 5.5).
            await postLine(tx, eventId, 'CARRIER_RECEIVABLE', 'DEBIT', 30_000);
            await postLine(tx, eventId, 'LUMPER_REVENUE', 'CREDIT', 30_000);
            await postLine(tx, eventId, 'DETENTION_EXPENSE', 'DEBIT', 50_000);
            await postLine(tx, eventId, 'CARRIER_RECEIVABLE', 'CREDIT', 50_000);
        });

        expect(await prisma.ledgerEntry.count({ where: { eventId } })).toBe(4);
    });

    it('rolls back the event and every line when the journal does not balance', async () => {
        const appointmentId = await newAppointmentId();
        const eventId = newId();

        const error = await failureOf(
            withTx(async (tx) => {
                await tx.appointmentEvent.create({
                    data: { id: eventId, appointmentId, eventType: 'NO_SHOW' },
                });
                await postLine(tx, eventId, 'CARRIER_RECEIVABLE', 'DEBIT', 150_000);
                await postLine(tx, eventId, 'NO_SHOW_REVENUE', 'CREDIT', 100_000);
            }),
        );

        expect(readDatabaseError(error)?.sqlState).toBe(SqlState.LEDGER_IMBALANCE);
        expect(mapDatabaseError(error)).toMatchObject({
            code: 'LEDGER_IMBALANCE',
            statusCode: 500,
        });
        expect(await prisma.appointmentEvent.count({ where: { id: eventId } })).toBe(0);
    });
});

describe('append-only audit tables', () => {
    const eventId = newId();
    const entryId = newId();

    beforeAll(async () => {
        const appointmentId = await newAppointmentId();

        await withTx(async (tx) => {
            await tx.appointmentEvent.create({
                data: { id: eventId, appointmentId, eventType: 'NO_SHOW' },
            });
            await tx.ledgerEntry.create({
                data: {
                    id: entryId,
                    eventId,
                    account: 'CARRIER_RECEIVABLE',
                    direction: 'DEBIT',
                    amountPaise: 150_000,
                },
            });
            await postLine(tx, eventId, 'NO_SHOW_REVENUE', 'CREDIT', 150_000);
        });
    });

    it('denies the API role UPDATE, DELETE and TRUNCATE before any trigger runs', async () => {
        const attempts = [
            prisma.ledgerEntry.update({ where: { id: entryId }, data: { amountPaise: 1 } }),
            prisma.appointmentEvent.delete({ where: { id: eventId } }),
            pgPool.query('TRUNCATE ledger_entries'),
        ];

        const failures = await Promise.all(attempts.map((attempt) => failureOf(attempt)));
        const states = failures.map((error) => readDatabaseError(error)?.sqlState);

        expect(states).toEqual(Array(3).fill(SqlState.INSUFFICIENT_PRIVILEGE));
    });

    const ownerMutations: Record<string, () => Promise<unknown>> = {
        'UPDATE ledger_entries': () =>
            ownerPool.query('UPDATE ledger_entries SET amount_paise = 1 WHERE id = $1', [entryId]),
        'DELETE FROM ledger_entries': () =>
            ownerPool.query('DELETE FROM ledger_entries WHERE id = $1', [entryId]),
        'UPDATE appointment_events': () =>
            ownerPool.query('UPDATE appointment_events SET details = NULL WHERE id = $1', [
                eventId,
            ]),
        'DELETE FROM appointment_events': () =>
            ownerPool.query('DELETE FROM appointment_events WHERE id = $1', [eventId]),
        'TRUNCATE ledger_entries': () => ownerPool.query('TRUNCATE ledger_entries'),
        'TRUNCATE appointments CASCADE': () => ownerPool.query('TRUNCATE appointments CASCADE'),
    };

    it.each(Object.entries(ownerMutations))('blocks even the owner: %s', async (_name, mutate) => {
        const error = await failureOf(mutate());

        expect(readDatabaseError(error)?.sqlState).toBe(SqlState.IMMUTABLE_RECORD);
        expect(mapDatabaseError(error)).toMatchObject({
            code: 'IMMUTABLE_RECORD',
            statusCode: 500,
        });
    });
});
