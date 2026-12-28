import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useAnchoredPopup } from './useAnchoredPopup';

export default function Tooltip({ children, content, position = 'bottom' }: { children: React.ReactNode; content: React.ReactNode; position?: 'top' | 'bottom' }) {
    const [visible, setVisible] = useState(false);
    const trigger = useRef<HTMLSpanElement>(null);
    const tip = useRef<HTMLDivElement>(null);
    const timer = useRef<ReturnType<typeof setTimeout>>();

    useAnchoredPopup(visible, trigger, tip, { align: 'center', preferAbove: position === 'top', gap: 8, onAnchorHidden: hide });

    function show() {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setVisible(true), 300);
    }

    function hide() {
        clearTimeout(timer.current);
        setVisible(false);
    }

    useEffect(() => () => clearTimeout(timer.current), []);
    useEffect(() => {
        if (!visible) return;
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                hide();
            }
        };
        window.addEventListener('keydown', escape, true);
        return () => window.removeEventListener('keydown', escape, true);
    }, [visible]);

    if (!content) return children;

    return <>
        <span ref={trigger} className="inline-flex" onMouseEnter={show} onMouseLeave={hide}
            onFocus={event => { if (event.target.matches(':focus-visible')) show(); }} onBlur={hide} onMouseDown={hide}>
            {children}
        </span>
        {visible && createPortal(
            <div role="tooltip" ref={tip}
                className="fixed z-[9999] px-2 py-1 text-xs bg-surface border border-border text-text rounded-md shadow-lg break-words pointer-events-none">
                {content}
            </div>,
            trigger.current?.closest('dialog[open]') ?? document.body
        )}
    </>;
}
