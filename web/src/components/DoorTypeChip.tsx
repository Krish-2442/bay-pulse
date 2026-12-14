import { Package, Snowflake } from 'lucide-react';

import type { components } from '../lib/apiSchema';

export type DoorType = components['schemas']['BoardDoor']['doorType'];

interface DoorTypeChipProps {
    doorType: DoorType;
}

const CHIP_BASE =
    'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-label font-semibold';

// Dry is the unmarked default; cold-chain is the only marked type (ice hue, icon and inset edge)
export function DoorTypeChip({ doorType }: DoorTypeChipProps) {
    if (doorType === 'REEFER') {
        return (
            <span className={`${CHIP_BASE} edge-cold border-cold-line bg-cold-subtle text-cold`}>
                <Snowflake className="size-3.5" aria-hidden="true" />
                Cold-chain
            </span>
        );
    }

    return (
        <span className={`${CHIP_BASE} border-line bg-sunken text-ink-1`}>
            <Package className="size-3.5" aria-hidden="true" />
            Dry
        </span>
    );
}
