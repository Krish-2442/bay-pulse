import { Router } from 'express';

import { sendError } from './error-handler.js';

export type DependencyCheck = (timeoutMs: number) => Promise<void>;

export interface ReadinessProbe {
    isDraining: () => boolean;
    checks: Record<string, DependencyCheck>;
}

type CheckStatus = 'ok' | 'down';

const READY_TIMEOUT_MS = 1_000;

const probe = async (check: DependencyCheck): Promise<CheckStatus> => {
    try {
        await check(READY_TIMEOUT_MS);
        return 'ok';
    } catch {
        return 'down';
    }
};

const runChecks = async (checks: Record<string, DependencyCheck>) => {
    const results = await Promise.all(
        Object.entries(checks).map(async ([name, check]) => [name, await probe(check)] as const),
    );

    return Object.fromEntries(results);
};

export const createHealthRouter = (readiness: ReadinessProbe): Router => {
    const router = Router();

    // Liveness never touches dependencies: a Redis outage must not make Kubernetes restart pods.
    router.get('/health', (_req, res) => {
        res.json({ success: true, data: { status: 'ok' } });
    });

    router.get('/ready', async (_req, res) => {
        if (readiness.isDraining()) {
            sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'Shutting down', { draining: true });
            return;
        }

        const checks = await runChecks(readiness.checks);
        const healthy = Object.values(checks).every((status) => status === 'ok');

        if (!healthy) {
            sendError(res, 503, 'DEPENDENCY_UNAVAILABLE', 'Dependency check failed', { checks });
            return;
        }

        res.json({ success: true, data: { status: 'ready', checks } });
    });

    return router;
};
