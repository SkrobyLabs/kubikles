import { type ReactNode, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import './config-editor/settings.css';

export default function ConfigEditorDialog({ children, close }: { children: ReactNode; close: () => void }) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        el.showModal();
        return () => el.close();
    }, []);

    return createPortal(
        <dialog ref={ref} role="dialog" className="settings-dialog" aria-label="Settings" aria-modal="true"
            onCancel={event => { event.preventDefault(); if (event.target === event.currentTarget) close(); }}
            onClick={event => { if (event.target === event.currentTarget) close(); }}>
            {children}
        </dialog>,
        document.body
    );
}
