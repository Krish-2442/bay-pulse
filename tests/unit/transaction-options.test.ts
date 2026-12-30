import { afterAll, describe, expect, it, vi } from 'vitest';

const transaction = vi.hoisted(() => vi.fn(async () => 'done'));

vi.mock('../../src/infra/db/prisma-client.js', () => ({
    prisma: { $transaction: transaction },
}));

afterAll(() => {
    vi.unstubAllEnvs();
});

describe('withTx', () => {
    it('waits as long for a connection as the pool does, so a sleeping database can wake', async () => {
        vi.stubEnv('DATABASE_CONNECT_TIMEOUT_MS', '10000');
        const { withTx } = await import('../../src/infra/db/tx.js');

        await withTx(async () => undefined);

        expect(transaction).toHaveBeenCalledWith(
            expect.any(Function),
            expect.objectContaining({ maxWait: 10_000 }),
        );
    });
});
