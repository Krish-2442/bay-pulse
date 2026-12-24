import { describe, expect, it, vi } from 'vitest';

import { shutdownBudgetFor } from '../../src/config/shutdown-budget.js';
import { runWithCooldown, type CooldownStore } from '../../src/startup-catch-up.js';

const HOST_KILLS_AFTER_MS = 30_000;

/** Same rules as SET NX and DEL, without a Redis server. */
const memoryStore = (): CooldownStore => {
    const keys = new Set<string>();

    return {
        claim: async (key) => {
            if (keys.has(key)) {
                return false;
            }

            keys.add(key);
            return true;
        },
        release: async (key) => {
            keys.delete(key);
        },
    };
};

describe('startup catch-up cooldown', () => {
    it('runs once, then skips restarts inside the cooldown', async () => {
        const store = memoryStore();
        const work = vi.fn(async () => 'done');

        expect(await runWithCooldown(store, 'sweep', 60, work)).toBe('ran');
        expect(await runWithCooldown(store, 'sweep', 60, work)).toBe('skipped');
        expect(work).toHaveBeenCalledOnce();
    });

    it('gives the cooldown back after a failure, so the next start tries again', async () => {
        const store = memoryStore();
        const work = vi.fn(async () => 'done');
        work.mockRejectedValueOnce(new Error('database asleep'));

        expect(await runWithCooldown(store, 'sweep', 60, work)).toBe('failed');
        expect(await runWithCooldown(store, 'sweep', 60, work)).toBe('ran');
    });

    it('does no work and does not throw while Redis is unreachable', async () => {
        const work = vi.fn(async () => 'done');
        const offline: CooldownStore = {
            claim: async () => {
                throw new Error('connection closed');
            },
            release: async () => undefined,
        };

        expect(await runWithCooldown(offline, 'sweep', 60, work)).toBe('failed');
        expect(work).not.toHaveBeenCalled();
    });
});

describe('shutdown budget', () => {
    it('fits requests and jobs inside the time a host allows with embedded workers', () => {
        const budget = shutdownBudgetFor(true);

        expect(budget.httpDrainMs + budget.workerDrainMs).toBeLessThan(budget.forcedExitMs);
        expect(budget.forcedExitMs).toBeLessThan(HOST_KILLS_AFTER_MS);
    });

    it('keeps the long request drain for an API without workers', () => {
        expect(shutdownBudgetFor(false).httpDrainMs).toBe(25_000);
    });
});
