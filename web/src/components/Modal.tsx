import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import type { MouseEvent, ReactNode, SyntheticEvent } from 'react';

import { Button } from './Button';

type DialogLayout = 'confirm' | 'form' | 'drawer' | 'nav';

interface DialogProps {
    title: string;
    onClose: () => void;
    // False while a request runs, so Escape and the backdrop cannot abandon it halfway
    canDismiss?: boolean;
    footer?: ReactNode;
    children: ReactNode;
}

interface ModalProps extends DialogProps {
    size?: 'confirm' | 'form';
}

interface DialogFrameProps extends DialogProps {
    layout: DialogLayout;
}

// No display classes on <dialog> itself: they would override the browser's display:none when closed
const PANEL_CLASSES: Record<DialogLayout, string> = {
    confirm: 'm-auto w-full max-w-md rounded-lg border',
    form: 'm-auto w-full max-w-lg rounded-lg border',
    drawer: 'my-0 mr-0 ml-auto h-dvh max-h-none w-full max-w-lg border-l',
    nav: 'my-0 mr-auto ml-0 h-dvh max-h-none w-72 max-w-full border-r',
};

const FRAME_CLASSES: Record<DialogLayout, string> = {
    confirm: 'flex max-h-[calc(100dvh-4rem)] flex-col',
    form: 'flex max-h-[calc(100dvh-4rem)] flex-col',
    drawer: 'flex h-full flex-col',
    nav: 'flex h-full flex-col',
};

/**
 * A native <dialog> opened with showModal(): the browser puts it in the top layer, keeps keyboard
 * focus inside it and turns Escape into a `cancel` event. Render it to open it, unmount it to close.
 */
function DialogFrame({
    layout,
    title,
    onClose,
    canDismiss = true,
    footer,
    children,
}: DialogFrameProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();

    useEffect(() => {
        const dialog = dialogRef.current;

        if (dialog === null) {
            return;
        }

        const opener =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialog.showModal();

        return () => {
            dialog.close();
            // Focus returns to whatever opened the dialog, so keyboard users keep their place
            opener?.focus();
        };
    }, []);

    function handleCancel(event: SyntheticEvent<HTMLDialogElement>): void {
        if (event.target !== event.currentTarget) {
            return;
        }

        // Escape would close the element by itself; React state stays the only source of truth instead
        event.preventDefault();

        if (canDismiss) {
            onClose();
        }
    }

    function handleBackdropClick(event: MouseEvent<HTMLDialogElement>): void {
        // The frame fills the panel, so only a click on the backdrop targets the <dialog> itself
        if (event.target === event.currentTarget && canDismiss) {
            onClose();
        }
    }

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby={titleId}
            aria-modal="true"
            onCancel={handleCancel}
            onClick={handleBackdropClick}
            className={`z-40 border-line bg-elevated p-0 text-body text-ink-1 shadow-lg backdrop:bg-scrim ${PANEL_CLASSES[layout]}`}
        >
            <div className={FRAME_CLASSES[layout]}>
                <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
                    <h2 id={titleId} className="min-w-0 truncate text-title font-semibold">
                        {title}
                    </h2>
                    <Button
                        variant="ghost"
                        aria-label="Close"
                        disabled={!canDismiss}
                        onClick={onClose}
                        className="px-2"
                        icon={<X className="size-4" aria-hidden="true" />}
                    />
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
                {footer !== undefined && (
                    <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
                        {footer}
                    </div>
                )}
            </div>
        </dialog>
    );
}

export function Modal({ size = 'form', ...dialogProps }: ModalProps) {
    return <DialogFrame layout={size} {...dialogProps} />;
}

export function Drawer(dialogProps: DialogProps) {
    return <DialogFrame layout="drawer" {...dialogProps} />;
}

// Left slide-over for the mobile menu: same focus trap, Escape and backdrop rules as every dialog
export function NavDrawer(dialogProps: DialogProps) {
    return <DialogFrame layout="nav" {...dialogProps} />;
}
