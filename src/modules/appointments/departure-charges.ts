/** Facility settings and recorded instants that decide what a departure costs. */
export interface DepartureInput {
    startsAt: Date;
    checkedInAt: Date;
    departedAt: Date;
    freeMinutes: number;
    detentionBlockPaise: number;
    palletCount: number;
    lumperPalletPaise: number;
}

/** Every amount is whole paise; nothing here is ever a fraction. */
export interface DepartureCharges {
    clockStartedAt: Date;
    dwellMinutes: number;
    detentionBlocks: number;
    detentionPaise: number;
    lumperPaise: number;
}

export const DETENTION_BLOCK_MINUTES = 15;

const MINUTE_MS = 60_000;

/** A truck that arrives early waits on its own time: the free-time clock starts at the slot. */
export const detentionClockStart = (checkedInAt: Date, startsAt: Date): Date => {
    return checkedInAt.getTime() > startsAt.getTime() ? checkedInAt : startsAt;
};

/** When detention starts accruing: clock start plus the facility's free minutes. */
export const detentionStartsAt = (clockStartedAt: Date, freeMinutes: number): Date => {
    return new Date(clockStartedAt.getTime() + freeMinutes * MINUTE_MS);
};

/**
 * Lumper is pallets times the per-pallet rate. Detention bills only completed 15-minute blocks
 * after free time, and dwell counts whole minutes, so 14 minutes 59 seconds over is still free.
 */
export const computeDepartureCharges = (input: DepartureInput): DepartureCharges => {
    const clockStartedAt = detentionClockStart(input.checkedInAt, input.startsAt);
    const elapsedMs = input.departedAt.getTime() - clockStartedAt.getTime();

    // A quick turnaround before the slot even started has dwelled zero minutes, never negative.
    const dwellMinutes = Math.max(0, Math.floor(elapsedMs / MINUTE_MS));
    const excessMinutes = Math.max(0, dwellMinutes - input.freeMinutes);
    const detentionBlocks = Math.floor(excessMinutes / DETENTION_BLOCK_MINUTES);

    return {
        clockStartedAt,
        dwellMinutes,
        detentionBlocks,
        detentionPaise: detentionBlocks * input.detentionBlockPaise,
        lumperPaise: input.palletCount * input.lumperPalletPaise,
    };
};
