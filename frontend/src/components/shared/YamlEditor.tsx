import React, { useEffect, useMemo, useRef, useState } from 'react';
import DraftEditor from '~/components/shared/DraftEditor';
import { useK8s, useNotification, useTheme, useUI } from '~/context';
import { ResolveTopLevelOwner } from '~/lib/wailsjs-adapter/go/app/App';
import { reviewRevisions, revision, serverIssue, type Resolution } from '~/lib/manifestMerge';
import type { Issue } from '~/lib/manifest';
import { getResource, getResourceByKind } from '~/utils/resourceRegistry';
import { extractControllerOwnerFromYaml } from '~/utils/k8s-helpers';
import { diagnosticText } from '~/utils/diagnosticText';
import { useTabActive } from './log-viewer/TabActiveContext';
import { useDraftTab } from './inspection/useDraftTab';
import DataEditor from './inspection/DataEditor';
import './inspection/yaml.css';

type Props = {
    resourceType: string; namespace?: string; resourceName: string; onClose: () => void;
    getYamlFn?: () => Promise<string>; updateYamlFn?: (value: string) => Promise<unknown>;
    tabContext?: string;
};
type Owner = { kind: string; name: string };
type Revision = ReturnType<typeof revision>;
type Mode = 'load' | 'poll' | 'compare' | 'save';

const viewports = new Map<string, { scrollTop: number; position: { lineNumber: number; column: number } }>();

export default function YamlEditor(props: Props) {
    // The dependency graph and controller shortcuts can also reach Secrets.
    if (!props.getYamlFn && getResource(props.resourceType)?.kind === 'Secret') {
        return <DataEditor {...props} namespace={props.namespace || ''} kind="Secret" initialMode="yaml" />;
    }
    return <ResourceEditor {...props} />;
}

function ResourceEditor({ resourceType, namespace = '', resourceName, onClose, getYamlFn, updateYamlFn, tabContext }: Props) {
    const { openTab, closeTab, openModal, closeModal } = useUI();
    const { currentContext, readyContext, selectedNamespaces, connectionError, triggerRefresh } = useK8s();
    const { currentTheme } = useTheme();
    const { addNotification } = useNotification();
    const visible = useTabActive();
    const context = useRef(tabContext || currentContext).current;
    const outOfScope = namespace && !selectedNamespaces.includes('*') && !selectedNamespaces.includes(namespace);
    const stale = !!connectionError || context !== currentContext || context !== readyContext || !!outOfScope;
    const resource = getYamlFn ? null : getResource(resourceType) ?? getResourceByKind(resourceType);
    const [base, setBase] = useState<Revision>();
    const [live, setLive] = useState<Revision>();
    const [content, setContent] = useState('');
    const [review, setReview] = useState(false);
    const [choices, setChoices] = useState<Record<string, Resolution>>({});
    const [busy, setBusy] = useState<Mode>();
    const [problem, setProblem] = useState<Issue>();
    const [needsRefresh, setNeedsRefresh] = useState(false);
    const dirty = !!base && base.source !== content;
    const tabId = useDraftTab(dirty);
    const key = tabId || JSON.stringify([context, resourceType, namespace, resourceName]);
    const editor = useRef<any>(null);
    const current = useRef({ content, stale, visible });
    current.current = { content, stale, visible };
    const sequence = useRef(0);
    const running = useRef<Mode>();
    const owner = useMemo(() => extractControllerOwnerFromYaml(base?.source || ''), [base]);
    const [top, setTop] = useState<Owner>();
    const target = top || owner;
    const [inspected, setInspected] = useState<Revision>();
    const checked = inspected?.source === content ? inspected : undefined;
    const plan = useMemo(() => base && checked && live && reviewRevisions(base, checked, live), [base, checked, live]);
    const changed = !!base && !!live && (base.version !== live.version || !!plan?.newer);
    const locked = stale || !!busy || needsRefresh;
    const issues = [...(plan?.issues ?? []), ...(problem ? [problem] : [])];
    const local = plan?.changes.filter(row => row.local).length || 0;

    useEffect(() => {
        if (!base || inspected?.source === content) return;
        const id = window.setTimeout(() => setInspected(revision(content)), 260);
        return () => window.clearTimeout(id);
    }, [content, inspected, base]);

    useEffect(() => {
        setTop(undefined);
        if (stale || !owner || !namespace) return;
        let active = true;
        ResolveTopLevelOwner(namespace, owner.kind, owner.name)
            .then((value: Owner) => { if (active && value?.kind) setTop(value); })
            .catch(() => { /* The immediate owner remains available. */ });
        return () => { active = false; };
    }, [owner, namespace, stale]);

    function editOwner() {
        if (!target || stale) return;
        const id = `${context}-yaml-${target.kind.toLowerCase()}-${namespace}-${target.name}`;
        openTab({
            id, context, title: target.name, actionLabel: 'Edit',
            content: <YamlEditor resourceType={target.kind} namespace={namespace} resourceName={target.name}
                onClose={() => closeTab(id)} tabContext={context} />,
        });
    }

    function restore() {
        const saved = viewports.get(key);
        if (!saved) return;
        requestAnimationFrame(() => {
            const model = editor.current?.getModel();
            if (!model || !current.current.visible) return;
            editor.current.setPosition(model.validatePosition(saved.position));
            editor.current.setScrollTop(saved.scrollTop);
        });
    }

    function accept(next: Revision, draft = next.source) {
        setBase(next);
        setLive(next);
        setContent(draft);
        setInspected(draft === next.source ? next : revision(draft));
        setReview(false);
        setChoices({});
        setProblem(undefined);
        setNeedsRefresh(false);
        restore();
    }

    async function read() {
        if (!getYamlFn && !resource) throw new Error('No YAML reader for ' + resourceType);
        const yaml = await (getYamlFn ? getYamlFn() : resource!.getYaml(namespace, resourceName));
        if (typeof yaml !== 'string') throw new Error('No YAML returned by the server.');
        const next = revision(yaml.replace(/\r\n/g, '\n'));
        if (next.issues.length || next.name !== resourceName || next.namespace !== namespace ||
            (resource && next.kind && resource.kind !== next.kind)) throw new Error('Unable to verify the requested object and its revision.');
        return next;
    }

    async function run(mode: Mode) {
        if (stale || running.current || (mode !== 'load' && !base)) return;
        const draft = checked ?? revision(content);
        if (mode !== 'poll') setProblem(undefined);
        if (mode === 'compare' || mode === 'save') {
            setInspected(draft);
            if (reviewRevisions(base!,draft,live!).issues.length) return;
        }
        const id = ++sequence.current;
        const valid = () => id === sequence.current && !current.current.stale;
        running.current = mode;
        if (mode !== 'poll') setBusy(mode);
        let written = false;
        try {
            const next = await read();
            if (!valid()) return;
            if (mode === 'load') { accept(next); return; }
            if (live?.source !== next.source) {
                setLive(next);
                setChoices({});
            }
            if (mode === 'poll' || !current.current.visible || current.current.content !== content) return;
            const check = reviewRevisions(base!, draft, next);
            if (mode !== 'save' || check.newer || !review) { setReview(true); return; }
            if (!check.changes.some(row => row.local)) return;
            if (updateYamlFn) await updateYamlFn(content);
            else await resource!.updateYaml(namespace, resourceName, content);
            written = true;
            if (!valid()) return;
            setReview(false);
            addNotification({ type: 'success', title: 'YAML saved', message: [context, namespace, resourceName].filter(Boolean).join(' / ') });
            triggerRefresh();
            const saved = await read();
            if (saved.uid !== next.uid) throw new Error('Object replaced.');
            if (valid()) accept(saved);
        } catch (error) {
            if (!valid()) return;
            if (written) {
                setNeedsRefresh(true);
                setProblem({ message: 'Saved. Reload to check the new server revision before editing again.' });
            } else if (mode === 'save' && /\b409\b|conflict|modified/i.test(String(error))) {
                try {
                    const fresh = await read();
                    if (valid()) {
                        setLive(fresh);
                        setChoices({});
                        setProblem({message:'The server changed during save. Compare again before retrying.'});
                    }
                } catch {
                    if (valid()) setProblem({message:'Save conflicted and the latest version is unavailable. Retry comparison.'});
                }
            } else if (mode !== 'poll') {
                setProblem(serverIssue(diagnosticText(String(error))));
                setReview(false);
            }
        } finally {
            if (id === sequence.current) {
                running.current = undefined;
                setBusy(undefined);
            }
        }
    }

    const command = useRef(run);
    command.current = run;
    useEffect(() => {
        let active = true;
        setReview(false);
        setChoices({});
        if (!stale && !base) queueMicrotask(() => { if (active) void command.current('load'); });
        return () => {
            active = false;
            sequence.current++;
            running.current = undefined;
            setBusy(undefined);
        };
    }, [stale]);
    useEffect(() => {
        if (stale || !visible || !dirty || needsRefresh) return;
        const timer = window.setInterval(() => void command.current('poll'), 20000);
        return () => clearInterval(timer);
    }, [visible, dirty, stale, needsRefresh]);

    function jump(line: number) {
        setReview(false);
        requestAnimationFrame(() => {
            const instance = editor.current;
            if (!instance) return;
            instance.layout();
            instance.focus();
            instance.setPosition({ lineNumber: line, column: 1 });
            instance.revealLineInCenter(line);
        });
    }

    function reload() {
        if (!dirty || needsRefresh) { void run('load'); return; }
        openModal({title: 'Discard the draft and reload?', content: [context,namespace,resourceName].filter(Boolean).join(' / '),
            confirmText: 'Discard and reload', onConfirm: () => { closeModal(); void command.current('load'); }});
    }

    function onMount(instance: any, monaco: any) {
        editor.current = instance;
        instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void command.current('compare'));
        const remember = () => {
            const position = instance.getPosition();
            if (!position || !current.current.visible) return;
            viewports.set(key, { scrollTop: instance.getScrollTop(), position });
            if (viewports.size > 100) viewports.delete(viewports.keys().next().value!);
        };
        instance.onDidScrollChange(remember);
        instance.onDidChangeCursorPosition(remember);
        restore();
    }

    function merge() {
        if (!plan || !live || locked) return;
        try {
            const merged = plan.merge(choices);
            accept(live, merged);
            setReview(true);
        } catch (err) {
            setProblem({ message: diagnosticText(String(err)) });
        }
    }

    const relevantIssues = issues.map((issue, i) => {
        const line = issue.line || (issue.field && checked?.lineFor(issue.field));
        const text = [issue.field, issue.message].filter(Boolean).join(' · ');
        return line ? <button key={i} className="inspection-link" onClick={() => jump(line)}>Line {line} · {text}</button>
            : <span key={i}>{text}</span>;
    });
    return <div className="manifest-editor" onKeyDownCapture={e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            e.stopPropagation();
            if (!locked && !review) void run('compare');
        }
    }}>
        <div className="manifest-toolbar">
            <div className="manifest-identity">
                <strong>{[context,namespace, resourceName].filter(Boolean).join(' / ')}</strong>
                <span>{base?.kind || resource?.kind || resourceType} {base && '· v' + base.version}
                    {dirty ? ' · Unsaved' : ''}{changed ? ' · Live v' + live?.version : ''}</span>
            </div>
            {!review && <button className="workspace-control" onClick={reload} disabled={!!busy || stale}>Reload</button>}
            {review && <button className="workspace-control" disabled={!!busy} onClick={() => {setReview(false); restore();}}>Back to editor</button>}
            {!review && <button className="workspace-control primary" title="Check the live version and compare changes (⌘/Ctrl S)"
                disabled={!base || locked} onClick={() => void run('compare')}>
                {busy === 'compare' ? 'Checking…' : changed ? 'Compare revisions' : 'Review changes'}</button>}
            {review && plan && !changed && <button className="workspace-control primary" disabled={locked || !local || !!plan.issues.length}
                onClick={() => void run('save')}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>}
            {review && changed && plan && !plan.replaced && <button className="workspace-control primary"
                disabled={locked || !!plan.issues.length || plan.conflicts.some(c => !['draft','live'].includes(choices[c.field]))}
                onClick={merge}>Review merged draft</button>}
            {!review && <button className="inspection-link" disabled={!!busy} onClick={onClose}>Close</button>}
        </div>
        <div className="manifest-notices">
            {stale && <p className="inspection-message warning" role="status">Read only. Return to {context}{namespace && ' / ' + namespace} to edit this draft.</p>}
            {owner && <div className="inspection-message">Controlled by <strong>{owner.kind}/{owner.name}</strong>
                {top && (top.kind !== owner.kind || top.name !== owner.name) && <> · Managed by <strong>{top.kind}/{top.name}</strong></>}.
                {' '}Changes may be overwritten.{' '}
                {target && getResourceByKind(target.kind) && <button className="inspection-link" disabled={stale} onClick={editOwner}>Edit {target.kind}</button>}</div>}
            {!!issues.length && <div role="alert" className="manifest-errors">{relevantIssues}</div>}
            {changed && !review && <p className="inspection-message warning" role="status">The server changed. Compare revisions before saving.</p>}
        </div>
        {!base && <p className="inspection-message p-3">{busy && 'Loading YAML…'}</p>}
        {base && <div className="flex-1 min-h-0" hidden={review}>
            <DraftEditor height="100%" defaultLanguage="yaml" value={content} onMount={onMount}
                theme={currentTheme?.type === 'light' ? 'light' : 'vs-dark'}
                onChange={text => {
                    if (locked || review) return;
                    setContent(text || '');
                    setProblem(undefined);
                    setChoices({});
                }}
                options={{ automaticLayout:true, readOnly:locked || review, minimap:{enabled:true}, scrollBeyondLastLine:false,
                    ariaLabel:'YAML draft', fontSize:13, lineNumbers:'on', folding:true, renderWhitespace:'selection', wordWrap:'off' }}/>
        </div>}
        {review && plan && live && checked && <div className="manifest-review">
            {plan.replaced ? <p className="inspection-message warning" role="alert">Object identity changed. This draft cannot be saved to the replacement.
                Return to the editor to copy your changes or reload.</p> :
            <>
                <div className="inspection-line">
                    <h3>{local} edited · {plan.changes.filter(row => row.remote).length} on server · {plan.conflicts.length} conflicts</h3>
                    <button className="inspection-link" disabled={locked} onClick={() => void run('compare')}>Refresh live</button>
                </div>
                {changed && <p className="inspection-message">Separate changes are kept automatically. Choose a version for each conflict.
                    Lists are compared together. Review the merged draft before saving.</p>}
                {plan.changes.length === 0 && <p className="inspection-message">No field changes.</p>}
                {plan.changes.map(row => <section key={row.field} className="manifest-change">
                    <div className="inspection-line">
                        <button className="inspection-link" onClick={() => jump(checked.lineFor(row.path))}>{row.field}</button>
                        {row.conflict ? <>
                            <span className="inspection-warning">Conflict</span>
                            <div className="workspace-segment" role="group" aria-label={row.field}>
                                {(['draft','live'] as const).map(choice => <button key={choice} disabled={locked}
                                    aria-pressed={choices[row.field] === choice}
                                    onClick={() => setChoices(prev => ({...prev, [row.field]:choice}))}>
                                    {choice === 'live' ? 'Keep live' : 'Use draft'}</button>)}
                            </div>
                        </> : <span>{row.local ? row.remote ? 'Same change' : 'Your edit' : 'Server change'}</span>}
                    </div>
                    <div className="manifest-values">
                        <Value label="Original" value={row.original}/>
                        <Value label="Draft" value={row.draft}/>
                        <Value label="Live" value={row.live}/>
                    </div>
                </section>)}
            </>}
        </div>}
    </div>;
}

function Value({ label, value }: {label:string; value:unknown}) {
    return <div><span>{label}</span>{value === undefined ? <em>Absent</em> : <pre>{JSON.stringify(value,null,2)}</pre>}</div>;
}
