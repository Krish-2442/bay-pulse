import { redis } from './infra/redis/redis-client.js';
import { sweepMissedNoShows } from './modules/appointments/appointments.worker.js';
import { expireStalePayments } from './modules/billing/payments.service.js';
import { queueMissingStatements } from './modules/documents/documents.service.js';
import { previousMonth } from './modules/documents/statement-source.js';
import { createLogger } from './shared/logger.js';

/** Remembers in Redis that a task ran recently, so frequent restarts do not repeat it. */
export interface CooldownStore {
    claim: (key: string, ttlSeconds: number) => Promise<boolean>;
    release: (key: string) => Promise<void>;
}

export type CatchUpOutcome = 'ran' | 'skipped' | 'failed';

export const SWEEP_COOLDOWN_SECONDS = 6 * 60 * 60;
// Shorter than the month it covers, so a statement whose job failed gets another chance.
export const STATEMENTS_COOLDOWN_SECONDS = 24 * 60 * 60;

const logger = createLogger('catch-up');

const redisCooldowns: CooldownStore = {
    claim: async (key, ttlSeconds) => {
        const stored = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
        return stored === 'OK';
    },
    release: async (key) => {
        await redis.del(key);
    },
};

/** Never throws: a failed task gives its cooldown back, so the next start tries again. */
export const runWithCooldown = async (
    store: CooldownStore,
    key: string,
    ttlSeconds: number,
    work: () => Promise<string>,
): Promise<CatchUpOutcome> => {
    try {
        if (!(await store.claim(key, ttlSeconds))) {
            return 'skipped';
        }
    } catch (error) {
        logger.warn({ err: error, key }, 'Catch-up skipped: cooldown unavailable');
        return 'failed';
    }

    try {
        const result = await work();
        logger.info({ key, result }, 'Catch-up finished');
        return 'ran';
    } catch (error) {
        logger.error({ err: error, key }, 'Catch-up failed');
        await store.release(key).catch(() => undefined);
        return 'failed';
    }
};

// The client rejects commands until it is connected, and the port opens before that.
const waitForRedis = async (): Promise<void> => {
    if (redis.status === 'ready') {
        return;
    }

    await new Promise<void>((resolve) => {
        redis.once('ready', () => resolve());
    });
};

const sweepOverdueWork = async (): Promise<string> => {
    const noShows = await sweepMissedNoShows();
    const payments = await expireStalePayments();

    return `marked ${noShows} no-shows, expired ${payments} payments`;
};

/**
 * Work that came due while a free host was asleep. Restarting replaces an overdue monthly
 * schedule with next month's, and a cleared Redis forgets every timer, so PostgreSQL is checked.
 */
export const runStartupCatchUp = async (): Promise<void> => {
    await waitForRedis();

    await runWithCooldown(
        redisCooldowns,
        'catchup:overdue-sweep',
        SWEEP_COOLDOWN_SECONDS,
        sweepOverdueWork,
    );

    const month = previousMonth(new Date());

    await runWithCooldown(
        redisCooldowns,
        `catchup:statements:${month}`,
        STATEMENTS_COOLDOWN_SECONDS,
        async () => {
            const queued = await queueMissingStatements(month);
            return `queued ${queued} missing statements for ${month}`;
        },
    );
};
