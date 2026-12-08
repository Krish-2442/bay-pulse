import { Warehouse } from 'lucide-react';

export function BrandMark() {
    return (
        <span className="inline-flex items-center gap-2 text-fg">
            <span className="inline-flex size-7 items-center justify-center rounded-md bg-primary text-on-primary">
                <Warehouse className="size-4" strokeWidth={1.75} />
            </span>
            <span className="text-base font-semibold tracking-tight">BayPulse</span>
        </span>
    );
}
