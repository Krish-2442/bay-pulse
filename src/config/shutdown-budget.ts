export interface ShutdownBudget {
    httpDrainMs: number;
    workerDrainMs: number;
    forcedExitMs: number;
}

/**
 * Hosts kill a process 30 seconds after SIGTERM. An API that also runs the workers has to share
 * that time between open requests and active jobs, and still close its connections at the end.
 */
export const shutdownBudgetFor = (embeddedWorkers: boolean): ShutdownBudget => {
    if (embeddedWorkers) {
        return { httpDrainMs: 10_000, workerDrainMs: 12_000, forcedExitMs: 28_000 };
    }

    return { httpDrainMs: 25_000, workerDrainMs: 0, forcedExitMs: 30_000 };
};
