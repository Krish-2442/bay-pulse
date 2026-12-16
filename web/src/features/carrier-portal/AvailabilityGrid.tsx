import { canStartRange, slotStateOf } from './bookingRules';
import type { AvailabilitySlot, SlotState } from './bookingRules';

interface AvailabilityGridProps {
    slots: AvailabilitySlot[];
    slotMinutes: number;
    slotCount: number;
    selectedStart: string | null;
    nowMs: number;
    onSelect: (startsAt: string) => void;
}

const SLOT_BASE =
    'relative flex h-14 flex-col items-start justify-center gap-0.5 overflow-hidden rounded-md border px-2.5 text-left';

const STATE_CLASSES: Record<SlotState | 'selected', string> = {
    available:
        'border-slot-available-line bg-slot-available text-ink-1 enabled:hover:border-line-strong',
    selected: 'border-transparent bg-slot-selected text-on-slot-selected',
    full: 'border-slot-booked-line bg-slot-booked text-ink-2',
    'too-soon': 'slot-hatch border-line text-ink-3',
};

function slotCaption(slot: AvailabilitySlot, state: SlotState): string {
    switch (state) {
        case 'available':
            return slot.freeDoors === 1 ? '1 door free' : `${slot.freeDoors} doors free`;
        case 'full':
            return 'Full';
        case 'too-soon':
            return 'Closed for booking';
    }
}

function selectedIndexes(
    slots: AvailabilitySlot[],
    selectedStart: string | null,
    slotCount: number,
): Set<number> {
    const indexes = new Set<number>();
    const startIndex = slots.findIndex((slot) => slot.startsAt === selectedStart);

    if (startIndex === -1) {
        return indexes;
    }

    for (let offset = 0; offset < slotCount; offset += 1) {
        indexes.add(startIndex + offset);
    }

    return indexes;
}

/**
 * One local day of slots for one door type. A slot can start a booking only when it and the next
 * slotCount - 1 slots are free and at least 30 minutes away; every other slot is a disabled button,
 * and its state is written out in text, never shown by colour alone.
 */
export function AvailabilityGrid({
    slots,
    slotMinutes,
    slotCount,
    selectedStart,
    nowMs,
    onSelect,
}: AvailabilityGridProps) {
    const selected = selectedIndexes(slots, selectedStart, slotCount);

    return (
        <div
            role="group"
            aria-label="Time slots (facility time)"
            className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2"
        >
            {slots.map((slot, index) => {
                const state = slotStateOf(slot, nowMs);
                const isSelected = selected.has(index);
                const canStart = canStartRange(slots, index, slotCount, slotMinutes, nowMs);
                const caption = slotCaption(slot, state);
                const toneClass = isSelected ? STATE_CLASSES.selected : STATE_CLASSES[state];
                const cursorClass = canStart ? '' : 'cursor-not-allowed';
                const title =
                    state === 'available' && !canStart
                        ? `Not enough free slots in a row for ${slotCount} slots`
                        : undefined;

                return (
                    <button
                        key={slot.startsAt}
                        type="button"
                        disabled={!canStart}
                        aria-pressed={isSelected}
                        aria-label={`${slot.localTime}, ${caption}`}
                        title={title}
                        onClick={() => onSelect(slot.startsAt)}
                        className={`${SLOT_BASE} ${toneClass} ${cursorClass}`}
                    >
                        {state === 'full' && !isSelected && (
                            <span
                                aria-hidden="true"
                                className="absolute inset-x-0 top-0 h-0.5 bg-slot-booked-mark"
                            />
                        )}
                        <span className="text-body font-semibold tabular-nums">
                            {slot.localTime}
                        </span>
                        <span className="text-meta tabular-nums">{caption}</span>
                    </button>
                );
            })}
        </div>
    );
}
