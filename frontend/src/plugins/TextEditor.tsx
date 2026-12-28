import React, { useMemo, useState, useRef } from 'react';
import { DiffEditor, type OnMount } from '@monaco-editor/react';
import MonacoDraft from '~/components/shared/DraftEditor';
import yaml from 'js-yaml';
import { useNotification, useTheme, useK8s, useUI } from '~/context';
import { BookmarkIcon, ClipboardDocumentIcon, SparklesIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useEvidence, utcTime } from '~/components/layout/Evidence';
import { buildLink } from '~/lib/links/codec';
import { normalizeKind, viewForKind } from '~/lib/links/kinds';
import { usePluginPages } from './pages';
import { usePluginPermission } from './PluginHost';
import { languageLabels, type TextEditorSpec } from './manifest';

type Draft = { content: string; language: string; storageFailed?: boolean };
type TextEditorProps = { id: string; spec: TextEditorSpec };
type Review = { formatted: string } | { problem: string; line: number; column: number };
type Session = { temporary: Draft; saved: Draft | null };
const padTab = 'plugin/scratchpad/notes';

function loadDraft(id: string, languages: TextEditorSpec['languages']): Draft {
    try {
        const stored = localStorage.getItem(`kubikles.${id}.language`);
        return {
            content: localStorage.getItem(`kubikles.${id}.content`) ?? '',
            language: languages.find(language => language === stored) ?? languages[0],
        };
    } catch {
        return { content: '', language: languages[0], storageFailed: true };
    }
}

// This toolbar belongs only to the built-in pad. External editor manifests
// never receive workspace information or any additional permissions.
function ScratchLinks({ insert, onPin }: { insert: (text: string) => void; onPin?: (view?: string) => void }) {
    const { currentContext, currentNamespace } = useK8s();
    const { bottomTabs, activeTabId, isTabStale } = useUI();
    const { items, reference } = useEvidence();
    const [selection, setSelection] = useState('');
    const options = new Map<string, { label: string; view: string }>();
    const related = bottomTabs.filter(tab => !isTabStale(tab)).sort((a,b) =>
        Number(b.id === activeTabId) - Number(a.id === activeTabId));
    // Whitelist identity fields. Never serialize a tab, finding, log message or manifest.
    for (const meta of [
        ...related.map(tab => tab.resourceMeta || tab.linkTarget),
        ...items.filter(item => item.context === currentContext),
    ]) {
        if (!meta || !currentContext) continue;
        const kind = normalizeKind(meta.kind);
        const view = viewForKind(kind);
        if (!kind || !view || !meta.name) continue;
        const { namespace, name } = meta;
        try {
            const { text, link } = buildLink({ target: 'tab', cluster: { context: currentContext }, view,
                namespaces: namespace ? [namespace] : undefined, resource: { kind, namespace, name,
                    uid: 'uid' in meta && typeof meta.uid === 'string' ? meta.uid : undefined }, action: 'details' });
            if (link.resource?.name === name) options.set(text, { label: [namespace, kind, name].filter(Boolean).join('/'), view });
        } catch { /* Unsupported references stay out of the picker. */ }
    }
    const selected = options.has(selection) ? selection : [...options.keys()][0];
    return <div className="flex items-center gap-2 flex-wrap px-4 py-2 border-b border-border text-xs">
        <button className="workspace-control" disabled={!currentContext}
            onClick={() => insert([currentContext, currentNamespace && currentNamespace !== '*' ? currentNamespace : 'All namespaces'].join(' / ') + ' ')}>Insert context</button>
        <button className="workspace-control" onClick={() => insert(utcTime(Date.now()) + ' ')}>Timestamp</button>
        {reference?.context === currentContext && reference && <button className="workspace-control" onClick={() => insert(utcTime(reference.at) + ' ')}>Marked time</button>}
        <select aria-label="Open or pinned resource" className="workspace-control min-w-0 flex-[1_1_128px] max-w-60" disabled={!options.size}
            value={selected || ''} onChange={event => setSelection(event.target.value)}>
            {!options.size && <option value="">Open or pin a resource</option>}
            {[...options].map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
        </select>
        <button className="workspace-control" disabled={!selected} onClick={() => insert(selected + ' ')}>Insert link</button>
        {onPin && <button className="workspace-control ml-auto" onClick={() => onPin(options.get(selected)?.view)}>
            <BookmarkIcon className="h-4 w-4" />Pin notes
        </button>}
    </div>;
}

export default function TextEditor(props: TextEditorProps) {
    const { bottomTabs, openTab, setActiveView } = useUI();
    const { id, spec } = props;
    const [session] = useState<Session>(() => ({ temporary: { content: '', language: spec.languages[0] }, saved: null }));
    if (id !== 'scratchpad') return <DraftEditor {...props} session={session} />;
    const existing = bottomTabs.find(tab => tab.id === padTab);
    if (existing) return <div className="workspace-page-head">
        <h1>Scratch Pad</h1><button onClick={() => openTab(existing)}>Focus notes tab</button>
    </div>;
    return <DraftEditor {...props} session={session} onPin={view => {
        openTab({ id: padTab, pluginId: id, context: null, title: 'Scratch Pad', pinned: true, keepAlive: true,
            content: <DraftEditor {...props} session={session} /> });
        setActiveView(view || 'pods');
    }} />;
}

function DraftEditor({ id, spec, session, onPin }: TextEditorProps & { session: Session; onPin?: (view?: string) => void }) {
    const storage = usePluginPermission(id, 'storage.draft');
    const persist = storage && spec.permissions.includes('storage.draft');
    const key = persist ? 'saved' : 'temporary';
    // A new Monaco model on a grant change keeps the two undo histories isolated.
    return <DraftSurface key={key} {...{ id, spec, persist, session, onPin }} />;
}

function DraftSurface({ id, spec, session, onPin, persist }: TextEditorProps & { session: Session; onPin?: (view?: string) => void; persist: boolean }) {
    const clipboard = usePluginPermission(id, 'clipboard.write');
    const canCopy = clipboard && spec.permissions.includes('clipboard.write');
    const { label, icon: Icon } = usePluginPages().menu[id];
    const { addNotification } = useNotification();
    const { currentTheme } = useTheme();
    const theme = currentTheme?.type === 'light' ? 'light' : 'vs-dark';
    const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
    const [draft, setDraft] = useState<Draft>(() => persist ? session.saved ?? loadDraft(id, spec.languages) : session.temporary);
    const { content, language } = draft;
    const [review, setReview] = useState<Review | null>(null);
    const preview = review && 'formatted' in review;
    const copyReason = !spec.permissions.includes('clipboard.write') ? 'Clipboard access is outside this editor’s permissions'
        : !canCopy ? 'Allow Copy to clipboard in Plugins' : !navigator.clipboard?.writeText ? 'Clipboard unavailable in this window' : '';
    const lines = useMemo(() => content.split('\n').length, [content]);

    function update(field: 'language' | 'content', value: string) {
        const next = { ...draft, [field]: value };
        setReview(null);
        if (persist) {
            try {
                localStorage.setItem(`kubikles.${id}.${field}`, value);
                if (next.storageFailed) {
                    const other = field === 'content' ? 'language' : 'content';
                    localStorage.setItem(`kubikles.${id}.${other}`, next[other]);
                }
                next.storageFailed = false;
            } catch {
                next.storageFailed = true;
            }
            session.saved = next;
        } else session.temporary = next;
        setDraft(next);
    }

    function edit(text: string, all = false) {
        const editor = editorRef.current;
        const range = all ? editor?.getModel()?.getFullModelRange() : editor?.getSelection();
        if (!editor || !range) return;
        editor.pushUndoStop();
        editor.executeEdits('notes', [{ range, text, forceMoveMarkers: true }]);
        editor.pushUndoStop();
        editor.focus();
        setReview(null);
    }

    function format() {
        try {
            const formatted = language === 'json' ? JSON.stringify(JSON.parse(content), null, 2)
                : yaml.dump(yaml.load(content, { schema: yaml.JSON_SCHEMA }), { lineWidth: -1, indent: 2 });
            setReview({ formatted });
        } catch (error: any) {
            const position = Number(error?.message?.match(/position (\d+)/)?.[1] ?? content.length);
            const before = content.slice(0, position).split('\n');
            const line = error?.mark ? error.mark.line + 1 : before.length;
            const column = error?.mark ? error.mark.column + 1 : before[before.length - 1].length + 1;
            setReview({ problem: 'Invalid ' + language.toUpperCase() + ' · ' + (error?.reason || error?.message || 'Check syntax'), line, column });
        }
    }

    async function copy() {
        if (copyReason) return;
        try {
            await navigator.clipboard.writeText(content);
            addNotification({ type: 'success', title: 'Copied to clipboard', message: '' });
        } catch (error) {
            addNotification({ type: 'error', title: 'Copy failed', message: String(error) });
        }
    }

    const options = { automaticLayout: true, wordWrap: 'on' as const, minimap: { enabled: false }, scrollBeyondLastLine: false };
    return <section className="flex flex-col h-full overflow-auto bg-background text-text">
        <header className="workspace-page-head titlebar-drag">
            <h1><Icon className="w-5 h-5 text-primary" />{label}</h1>
            <select className="workspace-control" value={language} aria-label="Syntax highlighting" disabled={!!preview}
                onChange={e => update('language', e.target.value)}>
                {spec.languages.map(l => <option key={l} value={l}>{languageLabels[l]}</option>)}
            </select>
            {preview ? <>
                <button onClick={() => setReview(null)}>Cancel</button>
                <button className="workspace-control primary" onClick={() => edit(review.formatted, true)}>Apply formatting</button>
            </> : <>
                {['json', 'yaml'].includes(language) && <button className="workspace-control" disabled={!content.trim()} onClick={format}>
                    <SparklesIcon className="h-4 w-4"/>Format
                </button>}
                <button className="workspace-control" onClick={copy} disabled={!!copyReason} title={copyReason || 'Copy all'}>
                    <ClipboardDocumentIcon className="w-4 h-4"/>Copy
                </button>
                <button className="workspace-control" onClick={() => edit('', true)}><TrashIcon className="w-4 h-4"/>Clear</button>
            </>}
        </header>
        {id === 'scratchpad' && !preview && <ScratchLinks insert={edit} onPin={onPin}/>}
        {review && 'problem' in review && <div className="inspection-message warning" role="alert">
            {review.problem} <button className="inspection-link" onClick={() => {
                const editor = editorRef.current;
                editor?.setPosition({ lineNumber: review.line, column: review.column });
                editor?.revealLineInCenter(review.line);
                editor?.focus();
            }}>Go to line {review.line}, column {review.column}</button>
        </div>}
        <div className="flex-1 min-h-40" hidden={!!preview}>
            <MonacoDraft height="100%" language={language} value={content} onChange={value => update('content', value || '')}
                onMount={editor => { editorRef.current = editor; }} theme={theme} options={options}/>
        </div>
        {preview && <>
            <p className="px-4 py-2 text-xs">Original → Formatted · Check values and comments before applying</p>
            <div className="flex-1 min-h-40">
                <DiffEditor theme={theme} height="100%" original={content} modified={review.formatted} language={language}
                    options={{ ...options, renderSideBySide: true, readOnly: true }} />
            </div>
        </>}
        <footer className="flex items-center flex-wrap gap-x-4 gap-y-1 px-4 py-2 text-xs border-t border-border bg-surface">
            <b role="status">{draft.storageFailed ? 'Save failed · Keep this draft open' : persist ? 'Saved locally' :
                onPin || id !== 'scratchpad' ? 'Temporary · cleared when you leave' : 'Temporary · cleared when the tab closes'}</b>
            <span>{lines} {lines === 1 ? 'line' : 'lines'} · {content.length} {content.length === 1 ? 'character' : 'characters'}</span>
            {copyReason && <span>{copyReason}</span>}
        </footer>
    </section>;
}
