import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExecuteResourceAction, GetCustomResourceYaml, ListEvents, PrepareResourceAction } from 'wailsjs/go/app/App';
import { load, JSON_SCHEMA } from 'js-yaml';
import { useK8s } from '~/context';
import { diagnosticText } from '~/utils/diagnosticText';
import { getResourceByKind } from '~/utils/resourceRegistry';
import { useRelated, ReadNotice } from '~/components/shared/inspection/related';
import { EventEntries } from '~/components/shared/inspection/EventTrail';
import { involved } from '~/components/shared/inspection/events';
import type { ActionPlan, ActionResult, ActionTarget, OperatorAction, ResourceRef } from './types';

function matches(next: ActionPlan, source: ResourceRef, action: OperatorAction, mode: string) {
    const fields = ['context','group','version','resource','namespace','name','uid'] as const;
    return !!next?.requestId && next.actionId === action.id && next.mode === mode && !!source.uid &&
        fields.every(key => source[key] === next.source?.[key]) && Array.isArray(next.targets) &&
        next.targets.every(t => t.uid && t.context === source.context && t.name) &&
        new Set(next.targets.map(t => t.uid)).size === next.targets.length;
}

export default function OperatorActionDialog({ action, source, onClose }: {
    action: OperatorAction; source: ResourceRef; onClose: () => void;
}) {
    const { currentContext, readyContext } = useK8s();
    const [mode, setMode] = useState(action.modes[0].id);
    const [plan, setPlan] = useState<ActionPlan | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState('');
    const [results, setResults] = useState<ActionResult[] | null>(null);
    const [revision, setRevision] = useState(0);
    const [request, setRequest] = useState('');
    const executing = useRef(false);
    const dialogRef = useRef<HTMLDialogElement>(null);
    const stale = source.context !== currentContext || (readyContext !== undefined && readyContext !== source.context);
    const selectable = action.modes.find(item => item.id === mode)?.selectTargets;
    useEffect(() => {
        let cancelled = false;
        setPlan(null);
        setSelected(new Set());
        setLoading(false);
        if (stale || executing.current || results) return;
        setLoading(true);
        setError('');
        async function discover() {
            try {
                const next = await PrepareResourceAction(source, action.id, mode);
                if (!matches(next,source,action,mode)) throw new Error('The preview does not match this resource or its targets. Refresh to try again.');
                if (!cancelled) setPlan(next);
            } catch (err) {
                if (!cancelled) setError(diagnosticText(String(err)));
            } finally {
                if (!cancelled) setLoading(false);
            }
        }
        queueMicrotask(() => { if (!cancelled) void discover(); });
        return () => { cancelled = true; };
    }, [source, action.id, mode, revision, stale, results]);
    useEffect(() => {
        const el = dialogRef.current!;
        el.showModal();
        return () => el.close();
    }, []);

    const targets = plan?.targets.filter(target => !selectable || selected.has(target.uid)) || [];
    const pending = targets.filter(t => t.pending).length;
    const canExecute = !!plan && matches(plan,source,action,mode) && !stale && !running && !loading && !!targets.length && !results;
    const execute = async () => {
        if (!plan || !canExecute || executing.current) return;
        executing.current = true;
        setRequest(plan.requestId);
        setRunning(true);
        setError('');
        try {
            const response: ActionResult[] = await ExecuteResourceAction({ ...plan, targets });
            // A missing result should never be interpreted as a successful command.
            if (!response || response.length !== targets.length || !targets.every(t => response.some(row => row.target.uid === t.uid))) {
                throw new Error('Incomplete response from the operator.');
            }
            setResults(response);
        } catch (err) {
            setError(diagnosticText(String(err)) + '. Refresh the preview before trying again. A request may already have been accepted.');
            setPlan(null);
        } finally { executing.current = false; setRunning(false); }
    };
    return createPortal(<dialog ref={dialogRef} className="workspace-dialog" aria-labelledby="operator-action-title"
        onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget && !running) onClose(); }}
        onCancel={event => { event.preventDefault(); if (!running) onClose(); }}>
        <header><h2 id="operator-action-title">{action.label.replace(/…$/, '')}</h2>
            <span>{results ? 'Operator response' : 'Review request'}</span></header>
        <div className="draft-target">
            <strong>{[source.context,source.namespace,source.name].filter(Boolean).join(' / ')}</strong>
            <code>{source.group}/{source.version} · {source.resource} · {source.uid}</code>
        </div>
        <div className="overflow-auto p-4 space-y-3 break-words">
            <p>{action.description}</p>
            {stale && <p role="alert" className="inspection-warning">Return to {source.context} for {results ? 'status and events' : 'a fresh preview'}.</p>}
            {!results && <>
                {action.modes.length > 1 && <fieldset disabled={running || stale} className="flex flex-wrap gap-4">
                    <legend className="sr-only">Action scope</legend>
                    {action.modes.map(option => <label key={option.id} className="flex items-center gap-2">
                        <input type="radio" name="operator-action-mode" checked={mode === option.id}
                            onChange={() => { setPlan(null); setMode(option.id); }}/>{option.label}
                    </label>)}
                </fieldset>}
                {loading && <p role="status" className="inspection-message">Discovering affected resources…</p>}
                {plan && !stale && <>
                    <p className="inspection-message">{plan.summary}</p>
                    {selectable && !!plan.targets.length && <div className="inspection-line">
                        <button className="inspection-link" disabled={running} onClick={() => setSelected(new Set(plan.targets.filter(t => !t.pending).map(t => t.uid)))}>
                            Select those needing changes</button>
                        <button className="inspection-link" disabled={running} onClick={() => setSelected(new Set())}>Clear</button>
                    </div>}
                    <div className="divide-y divide-border border border-border rounded-lg">
                        {!plan.targets.length && <p className="inspection-message p-3">No targets were returned.</p>}
                        {plan.targets.map(target => <label key={target.uid} className="flex items-center gap-3 p-3">
                            {selectable && <input type="checkbox" disabled={running} checked={selected.has(target.uid)} aria-label={'Include ' + target.name}
                                onChange={event => {
                                    const next = new Set(selected);
                                    if (event.target.checked) next.add(target.uid); else next.delete(target.uid);
                                    setSelected(next);
                                }}/>}
                            <span className="min-w-0 flex-1">
                                <strong>{[target.namespace,target.name].filter(Boolean).join(' / ')}</strong>
                                <code className="block text-xs">{target.kind} · {target.uid}</code>
                            </span>
                            {target.pending && <span className="inspection-warning text-xs">Already in requested state</span>}
                        </label>)}
                    </div>
                    <p>{targets.length} of {plan.targets.length} affected · {pending} already in requested state</p>
                </>}
                {running && <p role="status" className="inspection-message">Sending the reviewed request…</p>}
            </>}
            {error && <p role="alert" className="inspection-danger">{error}</p>}
            {results && <div role="status">
                <p className="inspection-message">The operator processes accepted requests asynchronously. Check status and events for each target.</p>
                {results.map(({ target, status, message, error }) => <section className="inspection-card" key={target.uid}>
                    <div className="inspection-line"><h3>{[target.namespace,target.name].filter(Boolean).join(' / ')}</h3>
                        <strong className={status === 'failed' ? 'inspection-danger' : 'inspection-good'}>
                            {status === 'requested' ? 'Request accepted' : status === 'pending' ? 'Already in requested state' : 'Request failed'}
                        </strong></div>
                    <code className="text-xs">{target.kind} · {target.uid}</code>
                    {error && <p className="inspection-danger">{diagnosticText(error)}</p>}
                    {message && <p>{diagnosticText(message)}</p>}
                    {!stale && <OperatorStatus target={target}/>}
                </section>)}
            </div>}
            {(plan || request) && <p className="inspection-message">Request ID · {plan?.requestId || request}</p>}
        </div>
        <footer>
            <button disabled={running} onClick={onClose}>{results ? 'Close' : 'Cancel'}</button>
            {!results && !loading && !running && <button disabled={stale}
                onClick={() => { setPlan(null); setLoading(true); setRevision(value => value + 1); }}>Refresh preview</button>}
            {!results && <button disabled={!canExecute} onClick={execute} className="workspace-primary">{running ? 'Requesting…' : 'Confirm request'}</button>}
        </footer>
    </dialog>, document.body);
}

function OperatorStatus({ target }: {target: ActionTarget}) {
    const [open,setOpen] = useState(false);
    const { kind, namespace, name, uid, group, version, resource } = target;
    const status = useRelated<string[]>('action-status/'+uid,open,async () => {
        const builtIn = !group && getResourceByKind(kind);
        const text = builtIn ? await builtIn.getYaml(namespace,name) : await GetCustomResourceYaml(group,version,resource,namespace,name);
        const item = load(text, {schema:JSON_SCHEMA}) as any;
        if (item?.metadata?.uid !== uid) throw new Error('This target was replaced. Its status belongs to a different object.');
        const state = item?.status;
        const conditions = Array.isArray(state?.conditions) ? state.conditions : [];
        return [state?.phase, ...conditions.map((c:any) => [c.type, c.status, c.reason, c.message].filter(Boolean).join(' · '))]
            .filter(Boolean).map(value => diagnosticText(String(value)));
    });
    const events = useRelated<any[]>('action-events/'+uid,open,async () =>
        ((await ListEvents('',namespace)) || []).filter((e:any) => involved(e).uid === uid));
    return <details className="mt-2" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
        <summary className="inspection-summary">Check status and events</summary>
        <button className="inspection-link mt-2" disabled={events.loading || status.loading} onClick={() => { events.reload(); status.reload(); }}>Refresh evidence</button>
        <ReadNotice resource="status" state={status}/>
        {status.value?.map((line,i) => <p key={i} className="inspection-message">{line}</p>)}
        {status.value?.length === 0 && <p className="inspection-message">No phase or conditions reported.</p>}
        <ReadNotice resource="events" state={events}/>
        {events.value && <EventEntries events={events.value}/>}
    </details>;
}
