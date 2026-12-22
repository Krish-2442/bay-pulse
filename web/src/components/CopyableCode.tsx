import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from './Button';

interface CopyableCodeProps {
    value: string;
    label: string;
}

const COPIED_FEEDBACK_MS = 2000;

export function CopyableCode({ value, label }: CopyableCodeProps) {
    const [isCopied, setIsCopied] = useState(false);

    useEffect(() => {
        if (!isCopied) {
            return;
        }

        const timer = window.setTimeout(() => setIsCopied(false), COPIED_FEEDBACK_MS);
        return () => window.clearTimeout(timer);
    }, [isCopied]);

    async function copyValue(): Promise<void> {
        try {
            await navigator.clipboard.writeText(value);
            setIsCopied(true);
        } catch {
            // Clipboard access can be refused (insecure origin, permissions); the code stays selectable
            setIsCopied(false);
        }
    }

    return (
        <div className="flex max-w-xs items-center justify-between gap-2 rounded-md border border-line bg-sunken px-3 py-2">
            <span className="min-w-0 font-mono text-meta break-all text-ink-1 select-all">
                {value}
            </span>
            <Button
                variant="ghost"
                className="h-7 px-2"
                aria-label={isCopied ? 'Copied' : `Copy ${label}`}
                onClick={() => void copyValue()}
                icon={
                    isCopied ? (
                        <Check className="size-4" aria-hidden="true" />
                    ) : (
                        <Copy className="size-4" aria-hidden="true" />
                    )
                }
            />
        </div>
    );
}
