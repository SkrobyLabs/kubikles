import React, { useEffect, useRef, useState } from 'react';
import DraftEditor from '~/components/shared/DraftEditor';
import { GetConfigMapYaml, GetSecretYaml, UpdateConfigMapYaml, UpdateSecretYaml, SaveDataEntryValue } from 'wailsjs/go/app/App';
import { useK8s, useNotification, useTheme } from '~/context';
import { CertificateLinks } from '~/plugins/CertificateMatches';
import { EditorValueActions } from '~/plugins/EditorValueActions';
import { useTabActive } from '../log-viewer/TabActiveContext';
import { ConsumerList, useConsumers } from './ConsumerList';
import { fieldChanges } from './changes';
import FieldChanges from './FieldChanges';
import {
    decodeText, downloadEntry, draftYaml, encodeText, fromDraftYaml, parseObject, readDraft, storedValue, writeDraft,
    type DataDraft, type DataKey, type DataKind,
} from './dataDraft';
import './dataEditor.css';
import { useDraftTab } from './useDraftTab';

export type DataEditorProps = {
    namespace: string; resourceName: string; onClose: () => void; tabContext?: string;
    expectedUID?: string; initialMode?: string;
};

function changed(kind: DataKind, row: DataKey, previous: any) {
    if (!Object.prototype.hasOwnProperty.call(previous[row.source] || {}, row.key)) return 'Added';
    try { return storedValue(kind, row) === previous[row.source][row.key] ? '' : 'Edited'; }
    catch { return 'Check value'; }
}

function DataComparison({ kind, live, draft, left, right }: {
    kind: DataKind; live: any; draft: any; left: string; right: string;
}) {
    if (kind !== 'Secret') return <FieldChanges before={live} after={draft} left={left} right={right} />;
    const changes = fieldChanges({ data: {}, ...live }, { data: {}, ...draft }).map(c => ({
        path: c.path, action: c.after === undefined ? 'Deleted' : c.before === undefined ? 'Added' : 'Changed',
    }));
    return <div className="inspection-table"><table aria-label="Masked Secret changes">
        <thead><tr><th>Field</th><th>{left} → {right}</th><th>Value</th></tr></thead>
        <tbody>{changes.map(c => <tr key={c.path}><td className="wrap"><code>{c.path}</code></td><td>{c.action}</td><td>Masked</td></tr>)}</tbody>
    </table></div>;
}

export default function DataEditor({ kind, namespace, resourceName, initialMode, expectedUID, onClose, tabContext }: DataEditorProps & { kind: DataKind }) {
    const secret = kind === 'Secret';
    const { currentContext } = useK8s();
    const { currentTheme } = useTheme();
    const { addNotification } = useNotification();
    const visible = useTabActive();
    const context = useRef(tabContext || currentContext).current;
    const stale = currentContext !== context;
    const get = secret ? GetSecretYaml : GetConfigMapYaml;
    const update = secret ? UpdateSecretYaml : UpdateConfigMapYaml;
    const [base, setBase] = useState<any>();
    const [draft, setDraft] = useState<DataDraft>();
    const [dirty, setDirty] = useState(false);
    useDraftTab(dirty);
    const [review, setReview] = useState<{ live: any; next: any }>();
    const [source, setSource] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [query, setQuery] = useState('');
    const [focused, setFocused] = useState<number>();
    const [until, setUntil] = useState(0);
    const [seconds, setSeconds] = useState(0);
    const [confirmReload, setConfirmReload] = useState(false);
    const [request, reload] = React.useReducer(n => n + 1, 0);
    const loaded = useRef(-1);
    const nextId = useRef(0);
    const sequence = useRef(0);
    const action = useRef<() => void>(() => {});
    const references = useConsumers(kind, namespace, resourceName, !stale && !!draft);

    const hide = () => setUntil(0);
    const reveal = () => { setUntil(Date.now() + 30000); setSeconds(30); };
    const focus = (id?: number) => { hide(); setFocused(id); setError(''); };
    const init = (doc: any) => {
        const rows = readDraft(kind, doc);
        setDraft(rows);
        setBase(doc);
        setDirty(false);
        setReview(undefined);
        nextId.current = rows.keys.length;
        setSource(initialMode === 'keyvalue' ? undefined : draftYaml(kind, rows));
        focus(rows.keys[0]?.id);
        setQuery('');
        setConfirmReload(false);
    };
    useEffect(() => {
        if (!until) return;
        if (!visible || stale) { hide(); return; }
        const id = window.setInterval(() => {
            const n = Math.ceil((until - Date.now()) / 1000);
            if (n <= 0) hide();
            else setSeconds(n);
        }, 200);
        window.addEventListener('blur', hide);
        document.addEventListener('visibilitychange', hide);
        return () => {
            window.clearInterval(id);
            window.removeEventListener('blur', hide);
            document.removeEventListener('visibilitychange', hide);
        };
    }, [until, visible, stale]);

    useEffect(() => {
        const id = ++sequence.current;
        setReview(undefined);
        setBusy(false);
        if (stale) return;
        if (loaded.current === request) return;
        setError('');
        setBusy(true);
        void Promise.resolve().then(() => id === sequence.current ? get(namespace, resourceName) : '').then((text: string) => {
            if (id === sequence.current) {
                init(parseObject(text, kind, namespace, resourceName, expectedUID));
                loaded.current = request;
            }
        }).catch(() => {
            if (id === sequence.current) setError(`Cannot read this ${kind}. Check access and confirm the object still has the selected UID.`);
        }).finally(() => { if (id === sequence.current) setBusy(false); });
        return () => { sequence.current++; };
    }, [namespace, resourceName, expectedUID, stale, request]);

    const read = async () => parseObject(await get(namespace, resourceName), kind, namespace, resourceName, base.metadata.uid);
    const edit = (next: DataDraft, changed = true) => {
        if (changed) setDirty(true);
        setDraft(next);
        nextId.current = Math.max(nextId.current, next.keys.length);
        setSource(undefined);
        setReview(undefined);
        setError('');
        setConfirmReload(false);
    };
    const convert = () => {
        if (!draft) return;
        try {
            const next = source === undefined ? draft : fromDraftYaml(kind, source, draft);
            const generated = writeDraft(kind, next);
            edit(next, false);
            return generated;
        } catch (err: any) { setError(err.message); }
    };
    const switchTo = (yaml: boolean) => {
        if (busy || !draft || (yaml && source !== undefined)) return;
        hide();
        if (!convert()) return;
        if (yaml) setSource(draftYaml(kind, draft));
    };
    const check = async () => {
        if (stale || busy || review) return;
        hide();
        const next = convert();
        if (!next) return;
        if (!fieldChanges(base, next).length) { setError('No changes to review.'); return; }
        const id = sequence.current;
        setBusy(true);
        try {
            const live = await read();
            if (id === sequence.current) setReview({ live, next });
        } catch { if (id === sequence.current) setError('Unable to verify the selected object. Review access and identity before saving.'); }
        finally { if (id === sequence.current) setBusy(false); }
    };
    action.current = check;

    const conflict = review && base.metadata.resourceVersion !== review.live.metadata.resourceVersion;
    const save = async () => {
        if (busy || stale || !review || conflict) return;
        const id = sequence.current;
        setBusy(true);
        setError('');
        let saved = false;
        try {
            const fresh = await read();
            if (id !== sequence.current) return;
            if (base.metadata.resourceVersion !== fresh.metadata.resourceVersion) {
                setReview({ ...review, live: fresh });
                return;
            }
            // Send JSON (valid YAML) to preserve quoted scalars and the reviewed resourceVersion.
            await update(namespace, resourceName, JSON.stringify(review.next));
            if (id !== sequence.current) return;
            saved = true;
            setDirty(false);
            addNotification({ type: 'success', title: kind + ' saved', message: namespace + '/' + resourceName });
            setReview(undefined);
            const doc = await read();
            if (id === sequence.current) init(doc);
        } catch {
            if (id === sequence.current) {
                setReview(undefined);
                setError(saved ? 'Saved. Reload to check the new revision.' : 'Save failed. Check permissions, immutability and the live revision.');
            }
        } finally { if (id === sequence.current) setBusy(false); }
    };

    if (stale) return <p className="inspection-message p-4">Return to {context} to continue editing {namespace}/{resourceName}.</p>;
    if (!draft || !base || (expectedUID && base.metadata.uid !== expectedUID)) return <div className="inspection-message p-4" role="status">
        {error || 'Reading ' + kind + '…'} {error && <button className="inspection-link" onClick={reload}>Retry</button>}
    </div>;

    const filtered = draft.keys.filter(k => k.key.toLowerCase().includes(query.toLowerCase()));
    const row = filtered.find(k => k.id === focused) || filtered[0];
    const opened = row && visible && until > Date.now() && row.id === focused;
    const patch = (props: Partial<DataKey>) => edit({ ...draft, keys: draft.keys.map(k => k === row ? { ...k, ...props } : k) });
    const add = () => {
        const names = new Set(draft.keys.map(k => k.key));
        let key = 'NEW_KEY';
        let suffix = 0;
        while (names.has(key)) key = 'NEW_KEY_' + ++suffix;
        const id = nextId.current++;
        setQuery('');
        focus(id);
        edit({ ...draft, keys: [...draft.keys, { key, id, value: '', encoding: 'text', source: 'data' }] });
        if (secret) reveal();
    };
    const editEncoding = () => {
        hide();
        try {
            if (row.encoding === 'text') patch({ value: encodeText(row.value), encoding: 'base64', source: secret ? 'data' : 'binaryData' });
            else patch({ value: decodeText(row.value), encoding: 'text', source: 'data' });
        } catch { setError('This value cannot be shown as UTF-8. Check its Base64 encoding or keep it as binary.'); }
    };
    const download = async () => {
        try { await SaveDataEntryValue(downloadEntry(row), row.key || 'value'); }
        catch { setError('Download failed. Check the encoding and destination.'); }
    };
    const names = draft.keys.map(k => k.key);
    const removed = ['data', 'binaryData'].flatMap(source => Object.keys(base[source] ?? {})).filter(k => !names.includes(k));
    const yaml = source !== undefined;
    return <div className="object-details data-editor flex h-full flex-col bg-background">
        <header className="object-heading">
            <div className="object-heading-content">
                <h2 className="object-title">{resourceName}
                    <span className="object-subtitle">{context} · {namespace} · {base.type || kind} · rev {base.metadata.resourceVersion}</span>
                </h2>
                <div className="object-actions">
                    <button className="workspace-control" onClick={onClose} disabled={busy}>Cancel</button>
                    {review ? <button className="inspection-primary" onClick={save} disabled={busy || conflict}>Save changes</button> :
                        <button className="inspection-primary" disabled={busy} onClick={check}>Review changes</button>}
                </div>
            </div>
            <div className="object-tabs">
                <button aria-pressed={!yaml && !review} onClick={() => switchTo(false)}>Keys · {draft.keys.length}</button>
                <button aria-pressed={yaml} onClick={() => switchTo(true)}>YAML</button>
                {review && <button aria-pressed>Review</button>}
                <button onClick={() => { hide(); setConfirmReload(true); }} disabled={busy}>Reload</button>
            </div>
        </header>
        {confirmReload && <div className="inspection-message px-4">Discard this draft and read the live object?
            <button className="inspection-link mx-3" onClick={() => { setConfirmReload(false); reload(); }}>Discard and reload</button>
            <button className="inspection-link" onClick={() => setConfirmReload(false)}>Keep draft</button>
        </div>}
        {error && <div className="inspection-message warning px-4" role="alert">{error}</div>}
        {base.immutable && <p className="inspection-message warning px-4">Immutable · data changes require a new object.</p>}
        {yaml ? <>
            {secret && <p className="inspection-message px-4">Data and annotations are masked. Change individual values in Keys.</p>}
            <div className="flex-1 min-h-0 overflow-hidden">
                <DraftEditor height="100%" defaultLanguage="yaml" value={source} onChange={v => { setSource(v ?? ''); setDirty(true); }}
                    onMount={(editor, monaco) => editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => action.current())}
                    theme={currentTheme?.type === 'light' ? 'light' : 'vs-dark'}
                    options={{ automaticLayout: true, readOnly: busy, fontSize: 13, scrollBeyondLastLine: false, minimap: { enabled: false } }} />
            </div>
        </> : <div className="min-h-0 flex-1 overflow-auto p-4">
            {review ? <section className="inspection-card">
                <div className="inspection-line"><h3>Review changes</h3><button className="inspection-link" onClick={() => switchTo(false)}>Continue editing</button></div>
                {conflict && <>
                    <p className="inspection-message warning">The live revision changed to {review.live.metadata.resourceVersion}. Saving is paused. Keep your draft for comparison or reload.</p>
                    <DataComparison kind={kind} live={base} draft={review.live} left="Original" right="Live" />
                </>}
                <DataComparison kind={kind} live={review.live} draft={review.next} left="Live" right="Draft" />
            </section> : <fieldset disabled={busy} className="data-columns inspection-card">
                <div className="data-index">
                    <div className="flex gap-2">
                        <input className="data-field flex-1" aria-label="Search keys" placeholder="Search keys" value={query}
                            onChange={e => { hide(); setQuery(e.target.value); }} />
                        <button className="workspace-control" onClick={add}>Add key</button>
                    </div>
                    <div className="data-keys" aria-label="Key index">
                        {filtered.map(k => <button key={k.id} onClick={() => focus(k.id)} aria-pressed={row === k}>
                            <code>{k.key || '(unnamed)'}</code>
                            <small>{[k.encoding === 'base64' && 'Binary', changed(kind, k, base)].filter(Boolean).join(' · ')}</small>
                        </button>)}
                        {removed.map(key => <span key={key}><s>{key}</s> · Deleted</span>)}
                        {!filtered.length && <p className="inspection-message">{query ? 'No keys match.' : 'No keys yet.'}</p>}
                    </div>
                </div>
                {row && <div className="min-w-0" key={row.id}>
                    <input className="data-field w-full font-mono" placeholder="Key" aria-label="Key" value={row.key} autoComplete="off" spellCheck={false}
                        onChange={e => patch({ key: e.target.value })} />
                    <div className="inspection-line">
                        <h3>{row.encoding === 'base64' ? 'Base64' : 'Text'}</h3>
                        <button className="inspection-link" onClick={editEncoding}>{row.encoding === 'text' ? 'Use Base64' : 'Use text'}</button>
                        <button className="inspection-link" onClick={download}>Download value</button>
                        <button className="inspection-link inspection-danger" onClick={() => {
                            focus(); edit({ ...draft, keys: draft.keys.filter(k => k !== row) });
                        }}>Delete key</button>
                    </div>
                    {secret && <div className="inspection-line">
                        {opened ? <button className="workspace-control" onClick={hide}>Hide now · {seconds}s</button> : <>
                            <button className="workspace-control" onClick={() => { focus(row.id); reveal(); }}>Reveal for 30s</button>
                            <button className="workspace-control" onClick={() => { focus(row.id); patch({ value: '' }); reveal(); }}>Replace value</button>
                        </>}
                    </div>}
                    {!secret || opened ?
                        <textarea aria-label="Value" placeholder="Value" autoComplete="off" spellCheck={false} autoCapitalize="off"
                            className="data-field w-full font-mono" rows={7} value={row.value} onChange={e => patch({ value: e.target.value })} /> :
                        <p className="inspection-message">•••••••• · Value masked</p>}
                    <CertificateLinks value={secret ? {
                        checked: references.scanning,
                        available: !!references.state.value && !references.state.value.failed.includes('Ingress'),
                        hosts: [...new Set(references.state.value?.refs.flatMap(r => r.hosts ?? []) || [])],
                    } : undefined}>
                        <EditorValueActions entry={row} />
                    </CertificateLinks>
                </div>}
            </fieldset>}
            <ConsumerList result={references} focus={review ? undefined : row?.key} keys={names} />
        </div>}
    </div>;
}
