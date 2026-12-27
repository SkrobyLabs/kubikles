import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useConfig } from '~/context';
import ConfigEditor from './ConfigEditor';
import './config-editor/settings.css';

export default function ConfigEditorDialog() {
    const { showConfigEditor, closeConfigEditor } = useConfig();
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (!showConfigEditor || !el) return;
        el.showModal();
        return () => el.close();
    }, [showConfigEditor]);

    if (!showConfigEditor) return null;
    return createPortal(
        <dialog ref={ref} role="dialog" className="settings-dialog" aria-label="Settings" aria-modal="true"
            onCancel={event => { event.preventDefault(); if (event.target === event.currentTarget) closeConfigEditor(); }}
            onClick={event => { if (event.target === event.currentTarget) closeConfigEditor(); }}>
            <ConfigEditor/>
        </dialog>,
        document.body
    );
}
