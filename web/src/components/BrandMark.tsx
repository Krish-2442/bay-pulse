import { Warehouse } from 'lucide-react';

export function BrandMark() {
    return (
        <span className="inline-flex items-center gap-2 text-ink-1">
            <span className="inline-flex size-7 items-center justify-center rounded-md bg-accent text-on-accent">
                <Warehouse className="size-4" strokeWidth={1.75} />
            </span>
            <span className="text-title font-semibold">BayPulse</span>
        </span>
    );
}
