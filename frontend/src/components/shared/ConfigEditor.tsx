import { useEffect, useMemo, useRef, useState } from 'react';
import { useConfig } from '~/context';
import ConfigEditorDialog from './ConfigEditorDialog';
import ConfigEditorUI from './config-editor/ConfigEditorUI';
import AllSettings from './config-editor/AllSettings';
import SettingsReset from './config-editor/SettingsReset';
import SettingsText from './config-editor/SettingsText';
import { usePreferences } from './config-editor/usePreferences';
import { checkSettings, draftValues, encodeSettings } from './config-editor/settingsDraft';
import type { Destination, Navigate, SettingsMode } from './config-editor/SettingsHeader';

type Action = { target: Destination; path?: string };
type Draft = { text: string; original: string };

function LeaveDraft({ discard, cancel, apply }: {
    discard: () => void; cancel: () => void; apply?: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return <dialog className="workspace-dialog" ref={ref} data-escape-scope aria-label="Unsaved settings"
        onCancel={e => { e.preventDefault(); e.stopPropagation(); cancel(); }}>
        <header><h2>Unsaved settings</h2></header>
        <p className="p-4">{apply ? 'Save these changes before continuing?' :
            'Discard your edits and keep the last saved values?'}</p>
        <footer>
            <button autoFocus onClick={cancel}>Keep editing</button>
            <button className="inspection-danger" onClick={discard}>Discard draft</button>
            {apply && <button className="primary" onClick={apply}>Save and continue</button>}
        </footer>
    </dialog>;
}

export default function ConfigEditor() {
    const source = usePreferences();
    const { closeConfigEditor } = useConfig();
    const [mode, setMode] = useState<SettingsMode>('ui');
    const [path, setPath] = useState<string>();
    const [draft, setDraft] = useState<Draft | null>(null);
    const [reset, setReset] = useState(false);
    const [pending, setPending] = useState<Action | null>(null);
    const raw = mode === 'json' || mode === 'flat' ? mode : null;
    const values = useMemo(() => raw && draftValues(source.rows), [raw, source.rows]);
    const saved = useMemo(() => raw && values ? encodeSettings(raw, values, source.rows) : '', [raw, values, source.rows]);
    const text = draft?.text ?? saved;
    const check = useMemo(() => raw ? checkSettings(raw, text, source.rows) : null, [raw, text, source.rows]);
    const conflict = !!draft && draft.original !== saved;
    const valid = !!check && !check.errors.length && !conflict;

    function save() {
        if (!draft || !valid) return;
        if (check.changes.length) source.apply(check.data);
        setDraft(null);
    }

    useEffect(() => {
        if (!raw || pending || reset) return;
        function keyboard(e: KeyboardEvent) {
            if (e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                e.stopPropagation();
                save();
            }
        }
        window.addEventListener('keydown', keyboard, true);
        return () => window.removeEventListener('keydown', keyboard, true);
    });

    function proceed({ target, path }: Action) {
        setDraft(null);
        setPending(null);
        if (target === 'close') return closeConfigEditor();
        if (target === 'reset') return setReset(true);
        if (target === 'discard') return;
        setMode(target);
        setPath(path);
    }

    const navigate: Navigate = (target, path) => {
        if (target === mode) return;
        if (draft && check && values) {
            if (target === 'json' || target === 'flat') {
                if (!valid) return;
                const original = encodeSettings(target, values, source.rows);
                const text = encodeSettings(target, check.data, source.rows);
                setDraft(text === original ? null : { original, text });
                setMode(target);
                setPath(undefined);
                return;
            }
            setPending({ target, path });
            return;
        }
        proceed({ target, path });
    };

    return <ConfigEditorDialog close={() => navigate('close')}>
        {mode === 'ui' && <ConfigEditorUI source={source} navigate={navigate} path={path}/>}
        {mode === 'all' && <AllSettings source={source} navigate={navigate}/>}
        {raw && check && <SettingsText key={raw} mode={raw} source={source} navigate={navigate} content={text}
            dirty={!!draft} conflict={conflict} check={check} save={save} path={path}
            edit={text => setDraft(text === saved ? null : { text, original: draft?.original ?? saved })}/>}
        {reset && <SettingsReset source={source} close={() => setReset(false)}/>}
        {pending && <LeaveDraft cancel={() => setPending(null)}
            discard={() => proceed(pending)} apply={valid && !['discard', 'reset'].includes(pending.target)
                ? () => { save(); proceed(pending); } : undefined}/>}
    </ConfigEditorDialog>;
}
