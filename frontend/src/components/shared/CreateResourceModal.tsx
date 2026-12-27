import React, { useEffect, useMemo, useRef, useState } from 'react';
import DraftEditor from '~/components/shared/DraftEditor';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { CheckManifest, CreateResourceYAML } from 'wailsjs/go/app/App';
import { useK8s, useNotification, useTheme } from '~/context';
import { BUILTIN_KINDS } from '~/lib/links/kinds';
import { resourceTemplates } from '~/lib/resourceTemplates';
import { inspectManifest, type Issue } from '~/lib/manifest';
import { diagnosticText } from '~/utils/diagnosticText';

const templates = BUILTIN_KINDS.filter(place => Object.prototype.hasOwnProperty.call(resourceTemplates, place.view))
    .sort((a,b) => a.kind.localeCompare(b.kind));
type Props = { isOpen: boolean; onClose: () => void; onSuccess: () => void; view: string; namespace: string };

export default function CreateResourceModal(props: Props) {
    return props.isOpen ? <CreateDraft {...props}/> : null;
}

function CreateDraft({ view, namespace, onClose, onSuccess }: Props) {
    const { currentContext, namespaces } = useK8s();
    const { addNotification } = useNotification();
    const { currentTheme } = useTheme();
    const [context] = useState(currentContext);
    const [startNamespace] = useState(namespace && namespace !== '*' ? namespace : 'default');
    const [initial, setInitial] = useState(() => Object.prototype.hasOwnProperty.call(resourceTemplates, view) ? resourceTemplates[view](startNamespace) : '');
    const [content, setContent] = useState(initial);
    const [replacement, setReplacement] = useState<string | null>(null);
    const [review, setReview] = useState(false);
    const [busy, setBusy] = useState<'check' | 'create' | null>(null);
    const [checked, setChecked] = useState(false);
    const [issues, setIssues] = useState<Issue[]>([]);
    const dialog = useRef<HTMLDialogElement>(null);
    const editor = useRef<any>(null);
    const shortcut = useRef<() => void>(() => {});
    const draft = useMemo(() => inspectManifest(content), [content]);
    const { kind, name, prefix, namespace: ns, scope, apiVersion } = draft;
    const stale = !context || currentContext !== context;
    const disabled = stale || !!busy || draft.issues.length > 0 || replacement !== null;
    const locked = !!busy || review || replacement !== null;
    const target = [context, ns || (scope === false ? 'Cluster scope' : 'No namespace'), kind, name || (prefix && prefix + '…')].filter(Boolean).join(' / ');
    const secret = kind === 'Secret';
    const visible = draft.issues.length ? draft.issues : issues;

    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);

    function edit(next: string) {
        if (content === next) return;
        setChecked(false);
        setIssues([]);
        setReview(false);
        setContent(next);
    }
    function replace(id: string) {
        const next = id ? resourceTemplates[id](ns || startNamespace) : '';
        edit(next);
        setInitial(next);
        setReplacement(null);
    }
    function locate(issue: Issue) {
        const lineNumber = issue.line ?? draft.lineFor(issue.field || '');
        editor.current?.setPosition({ lineNumber, column: 1 });
        editor.current?.revealLineInCenter(lineNumber);
        editor.current?.focus();
    }
    async function submit(action: 'check' | 'create') {
        if (disabled || (action === 'create' && !review)) return;
        setBusy(action);
        setChecked(false);
        setIssues([]);
        try {
            if (action === 'check') {
                const errors = await CheckManifest(context, content) ?? [];
                setIssues(errors.map((cause: Record<string, string>) => ({
                    field: cause.field, message: secret ? cause.reason || 'Invalid secret field' : diagnosticText(cause.message || cause.reason),
                })));
                setChecked(!errors.length);
            } else {
                await CreateResourceYAML(context, content);
                addNotification({ type: 'success', title: 'Resource created', message: target });
                onSuccess();
                onClose();
            }
        } catch (error) {
            setReview(false);
            const message = diagnosticText(error instanceof Error ? error.message : String(error));
            setIssues([{ message: secret ? 'Secret request rejected. Check permissions, existing names and data encoding.' : message }]);
        } finally { setBusy(null); }
    }
    shortcut.current = () => {
        if (disabled) return;
        if (!review) setReview(true);
        else void submit('create');
    };

    return <dialog ref={dialog} className="workspace-dialog create-draft" aria-label="Create resource"
        onKeyDownCapture={event => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) shortcut.current();
        }}
        onCancel={event => { event.preventDefault(); if (!busy) review ? setReview(false) : onClose(); }}>
        <header>
            <h2>{review ? 'Confirm creation' : 'Create resource'}</h2>
            <span>{apiVersion}</span>
            <button disabled={!!busy} onClick={onClose} aria-label="Close draft"><XMarkIcon/></button>
        </header>
        <div className="draft-fields">
            <label>Template
                <select aria-label="Resource template" className="workspace-control" disabled={locked}
                    value={templates.find(t => t.kind === kind)?.view ?? ''}
                    onChange={event => content !== initial ? setReplacement(event.target.value) : replace(event.target.value)}>
                    <option value="">Custom YAML</option>
                    {templates.map(t => <option key={t.view} value={t.view}>{t.kind}</option>)}
                </select>
            </label>
            <label>Name
                <input className="workspace-filter" aria-label="Resource name" value={name} placeholder={prefix ? prefix + '…' : 'Name'}
                    disabled={locked || !draft.editable} onChange={e => edit(draft.setIdentity('name', e.target.value))}/>
            </label>
            <label>Namespace
                <input className="workspace-filter" list="draft-namespaces" aria-label="Destination namespace" value={ns}
                    placeholder={scope === false ? 'Cluster scope' : 'Namespace'}
                    disabled={locked || !draft.editable || (scope === false && !ns)} onChange={e => edit(draft.setIdentity('namespace', e.target.value))}/>
                <datalist id="draft-namespaces">{namespaces.filter(n => n !== '*').map(n => <option key={n}>{n}</option>)}</datalist>
            </label>
        </div>
        <div className="draft-target" role="status"><strong>{target}</strong>
            {checked && <span className="inspection-good">Server dry run passed</span>}
            {stale && <span className="inspection-danger">Context changed. Reopen in the intended context.</span>}
        </div>
        {replacement !== null && <div className="inspection-line px-4 pb-2">
            Replace this draft and discard edits?
            <button onClick={() => setReplacement(null)}>Keep draft</button>
            <button onClick={() => replace(replacement)}>Replace draft</button>
        </div>}
        {!!visible.length && <div className="draft-errors" role="alert">
            {visible.map((issue, i) => <button key={i} disabled={!!busy} onClick={() => locate(issue)}>
                <strong>Line {issue.line ?? draft.lineFor(issue.field || '')} {issue.field}</strong> · {issue.message}
            </button>)}
        </div>}
        <div className="min-h-0 flex-1 overflow-hidden">
            <DraftEditor height="100%" defaultLanguage="yaml" value={content}
                theme={currentTheme?.type === 'light' ? 'light' : 'vs-dark'}
                onChange={value => { if (!locked) edit(value ?? ''); }}
                onMount={instance => {
                    editor.current = instance;
                    instance.focus();
                }}
                options={{ minimap: { enabled: false }, automaticLayout: true, readOnly: locked,
                    fontSize: 13, scrollBeyondLastLine: false, lineNumbers: 'on', folding: true, renderWhitespace: 'selection' }}/>
        </div>
        <footer className="flex-wrap">
            <span>{review ? 'Creates one object at the destination above.' : '⌘ / Ctrl + Enter to review'}</span>
            <button onClick={onClose} disabled={!!busy}>Cancel</button>
            {review ? <button disabled={!!busy} onClick={() => setReview(false)}>Edit draft</button>
                : <button disabled={disabled} onClick={() => void submit('check')}>{busy === 'check' ? 'Checking…' : 'Server dry run'}</button>}
            <button className="workspace-primary" disabled={disabled} onClick={() => shortcut.current()}>
                {review ? busy === 'create' ? 'Creating…' : 'Create' : 'Review creation'}
            </button>
        </footer>
    </dialog>;
}
