import { afterEach, describe, expect, it, vi } from 'vitest';

import { shutdownBudgetFor } from '../../src/config/shutdown-budget.js';
import {
    DEMO_TOP_UP_COOLDOWN_SECONDS,
    DEMO_TOP_UP_TIMEOUT_MS,
    runWithCooldown,
    SWEEP_COOLDOWN_SECONDS,
    type CooldownStore,
} from '../../src/startup-catch-up.js';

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

describe('demo top-up before the workers', () => {
    const calls: string[] = [];

    const loadStartup = async (demoMode: string, redisStatus = 'ready') => {
        calls.length = 0;

        vi.resetModules();
        vi.stubEnv('DEMO_MODE', demoMode);
        vi.doMock('../../src/infra/redis/redis-client.js', () => ({
            redis: {
                status: redisStatus,
                once: () => undefined,
                set: async (key: string, _value: string, _mode: string, ttlSeconds: number) => {
                    calls.push(`claim ${key} ${ttlSeconds}`);
                    return 'OK';
                },
            },
        }));
        vi.doMock('../../src/demo-top-up.js', () => ({
            topUpDemoData: async () => {
                calls.push('top-up');
                return null;
            },
        }));
        vi.doMock('../../src/modules/appointments/appointments.worker.js', () => ({
            sweepMissedNoShows: async () => 0,
        }));
        vi.doMock('../../src/modules/billing/payments.service.js', () => ({
            expireStalePayments: async () => 0,
        }));
        vi.doMock('../../src/modules/documents/documents.service.js', () => ({
            queueMissingStatements: async () => 0,
        }));

        return import('../../src/startup-catch-up.js');
    };

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.doUnmock('../../src/infra/redis/redis-client.js');
        vi.doUnmock('../../src/demo-top-up.js');
        vi.doUnmock('../../src/modules/appointments/appointments.worker.js');
        vi.doUnmock('../../src/modules/billing/payments.service.js');
        vi.doUnmock('../../src/modules/documents/documents.service.js');
        vi.resetModules();
    });

    it('tops up under a 6-hour cooldown, the same as the no-show sweep', async () => {
        const { topUpDemoBeforeWorkers } = await loadStartup('true');

        await topUpDemoBeforeWorkers();

        expect(calls).toEqual(['claim catchup:demo-top-up 21600', 'top-up']);
        expect(DEMO_TOP_UP_COOLDOWN_SECONDS).toBe(SWEEP_COOLDOWN_SECONDS);
    });

    it('does nothing outside demo mode', async () => {
        const { topUpDemoBeforeWorkers } = await loadStartup('false');

        await topUpDemoBeforeWorkers();

        expect(calls).toEqual([]);
    });

    it('gives up after 20 seconds without Redis, so the workers still start', async () => {
        const { topUpDemoBeforeWorkers } = await loadStartup('true', 'connecting');
        vi.useFakeTimers();
        let finished = false;

        const waiting = topUpDemoBeforeWorkers().then(() => {
            finished = true;
        });
        await vi.advanceTimersByTimeAsync(DEMO_TOP_UP_TIMEOUT_MS - 1);
        const finishedEarly = finished;
        await vi.advanceTimersByTimeAsync(1);
        await waiting;

        expect(DEMO_TOP_UP_TIMEOUT_MS).toBe(20_000);
        expect(finishedEarly).toBe(false);
        expect(calls).toEqual([]);
    });
});
