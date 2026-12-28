import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import type { MenuPosition } from '~/context/MenuContext';

interface RowActionsProps {
    name: string;
    namespace?: string;
    isOpen: boolean;
    menuPosition: MenuPosition;
    onOpenChange: (open: boolean, button?: HTMLElement | null) => void;
    children: ReactNode;
    /** A separate trigger, such as a pod square in topology. */
    anchor?: HTMLElement;
}

const enabled = 'button:not(:disabled), a[href]';

/** All resource menus share placement, keyboard navigation and dismissal.
 * Keep native buttons so every action exposes its own name and disabled state. */
export default function RowActions({ name, namespace, isOpen, menuPosition, onOpenChange, children, anchor }: RowActionsProps) {
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const id = useId();
    const label = `Actions for ${name}`;

    useLayoutEffect(() => {
        if (isOpen) panel.current?.querySelector<HTMLElement>(enabled)?.focus({ preventScroll: true });
    }, [isOpen, anchor]);

    useEffect(() => {
        if (!isOpen) return;
        function dismiss(event: Event) {
            const target = event.target;
            // Only scrolling an ancestor of the row moves the anchor.
            // The sidebar may still be revealing its active item.
            if (event.type === 'scroll' && target instanceof Node && !target.contains(anchor ?? trigger.current)) return;
            if (target instanceof Node && (panel.current?.contains(target) || (anchor ?? trigger.current)?.contains(target))) return;
            onOpenChange(false);
        }
        document.addEventListener('pointerdown', dismiss);
        document.addEventListener('focusin', dismiss);
        window.addEventListener('scroll', dismiss, true);
        window.addEventListener('resize', dismiss);
        window.addEventListener('zoom:changed', dismiss);
        return () => {
            document.removeEventListener('pointerdown', dismiss);
            document.removeEventListener('focusin', dismiss);
            window.removeEventListener('scroll', dismiss, true);
            window.removeEventListener('resize', dismiss);
            window.removeEventListener('zoom:changed', dismiss);
        };
    }, [isOpen, onOpenChange, anchor]);

    function navigate(event: KeyboardEvent<HTMLDivElement>) {
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(enabled));
        const index = items.indexOf(document.activeElement as HTMLElement);
        if (event.key === 'Escape' || (event.key === 'Tab' && (event.shiftKey ? index <= 0 : index === items.length - 1))) {
            // Tab continues from the row instead of the end of the portal.
            if (event.key === 'Escape' || event.shiftKey) event.preventDefault();
            event.stopPropagation();
            (anchor ?? trigger.current)?.focus({ preventScroll: true });
            onOpenChange(false);
            return;
        }
        if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
            (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
    }

    return <>
        {!anchor && <button type="button" ref={trigger} aria-label={label} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined}
            aria-description={namespace ? `Namespace ${namespace}` : undefined}
            title={namespace ? `${label} · ${namespace}` : label}
            onClick={event => {
                event.stopPropagation();
                onOpenChange(!isOpen, trigger.current);
            }}
            className="p-1 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition-colors">
            <EllipsisVerticalIcon className="h-5 w-5" />
        </button>}
        {isOpen && createPortal(
            <div id={id} ref={panel} role="group" aria-label={label}
                className="w-48 bg-surface-light border border-border rounded-md shadow-lg py-1"
                style={{ position: 'fixed', ...menuPosition, maxWidth: 'calc(100% - 16px)', overflowY: 'auto', zIndex: 99999 }}
                onKeyDown={navigate} onClick={event => event.stopPropagation()}>
                {children}
            </div>, document.body)}
    </>;
}
