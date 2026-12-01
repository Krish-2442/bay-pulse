import { describe, expect, it } from 'vitest';

import { pgPool } from '../../src/infra/db/pg-pool.js';
import { readDatabaseError, SqlState } from '../../src/shared/pg-errors.js';
import { failureOf, ownerPool } from '../helpers/db-fixtures.js';

const TABLE_PRIVILEGES = [
    'SELECT',
    'INSERT',
    'UPDATE',
    'DELETE',
    'TRUNCATE',
    'REFERENCES',
    'TRIGGER',
];

// Table-wide privileges only; money and booking rows get column-level UPDATE (checked below).
const EXPECTED_TABLE_GRANTS: Record<string, string[]> = {
    appointment_events: ['INSERT', 'SELECT'],
    appointments: ['INSERT', 'SELECT'],
    dock_doors: ['INSERT', 'SELECT', 'UPDATE'],
    facilities: ['INSERT', 'SELECT', 'UPDATE'],
    ledger_entries: ['INSERT', 'SELECT'],
    oauth_accounts: ['INSERT', 'SELECT'],
    organizations: ['INSERT', 'SELECT', 'UPDATE'],
    payments: ['INSERT', 'SELECT'],
    refresh_tokens: ['INSERT', 'SELECT', 'UPDATE'],
    subscriptions: ['INSERT', 'SELECT'],
    users: ['INSERT', 'SELECT', 'UPDATE'],
};

const UPDATABLE_COLUMNS: [string, string[]][] = [
    ['appointments', ['dock_door_id', 'ends_at', 'pallet_count', 'starts_at', 'status']],
    ['payments', ['captured_at', 'gateway_payment_id', 'method', 'status']],
    ['subscriptions', ['period_end', 'period_start']],
];

describe('baypulse_app privileges', () => {
    it('holds exactly the table privileges the API needs, none on migrations', async () => {
        const { rows } = await ownerPool.query<{ table_name: string; privileges: string[] }>(
            `SELECT c.relname AS table_name,
                    array_agg(p.privilege ORDER BY p.privilege) AS privileges
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
              CROSS JOIN unnest($1::text[]) AS p(privilege)
              WHERE c.relkind = 'r'
                AND has_table_privilege('baypulse_app', c.oid, p.privilege)
              GROUP BY c.relname`,
            [TABLE_PRIVILEGES],
        );

        const grants = Object.fromEntries(rows.map((row) => [row.table_name, row.privileges]));
        expect(grants).toEqual(EXPECTED_TABLE_GRANTS);
    });

    it.each(UPDATABLE_COLUMNS)('updates only lifecycle columns of %s', async (table, columns) => {
        const { rows } = await ownerPool.query<{ column_name: string }>(
            `SELECT attname AS column_name
               FROM pg_attribute
              WHERE attrelid = $1::regclass
                AND attnum > 0
                AND NOT attisdropped
                AND has_column_privilege('baypulse_app', attrelid, attnum, 'UPDATE')
              ORDER BY attname`,
            [table],
        );

        expect(rows.map((row) => row.column_name)).toEqual(columns);
    });

    it('is refused when it tries to rewrite a payment amount or change the schema', async () => {
        const rewrite = await failureOf(
            pgPool.query('UPDATE payments SET amount_paise = 1 WHERE false'),
        );
        const create = await failureOf(pgPool.query('CREATE TABLE intruder (id integer)'));

        expect(readDatabaseError(rewrite)?.sqlState).toBe(SqlState.INSUFFICIENT_PRIVILEGE);
        expect(readDatabaseError(create)?.sqlState).toBe(SqlState.INSUFFICIENT_PRIVILEGE);
    });

    it('runs every session with server-side lock, statement and idle timeouts', async () => {
        const { rows } = await pgPool.query(
            `SELECT current_setting('lock_timeout') AS lock_timeout,
                    current_setting('statement_timeout') AS statement_timeout,
                    current_setting('idle_in_transaction_session_timeout') AS idle_timeout`,
        );

        expect(rows[0]).toEqual({
            lock_timeout: '3s',
            statement_timeout: '5s',
            idle_timeout: '15s',
        });
    });
});
