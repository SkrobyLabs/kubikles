import React, { useEffect, useRef, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { CheckBulkTarget } from 'wailsjs/go/app/App';
import type { k8s } from 'wailsjs/go/models';
import { useK8s } from '~/context';
import { selectedUid } from '~/utils/checkedDelete';
import { diagnosticText } from '~/utils/diagnosticText';
import { ResultTable } from './inspection/ResultTable';

type Target = k8s.BulkTarget;
type Result = { name: string; namespace: string; success: boolean; message: string; skipped?: boolean; attempt?: number };
type Props = {
    isOpen: boolean;
    kind: string;
    customResource?: Pick<Target, 'group' | 'version' | 'resource'>;
    onClose: () => void;
    action: string;
    actionLabel: string;
    items: any[];
    onConfirm: (items: any[], delay: number, targets: Target[], signal: AbortSignal) => Promise<void>;
    onPause?: () => void;
    onResume?: () => void;
    onExportYaml?: ((items: any[], opts: any) => Promise<void>) | null;
    progress: { status: string; total: number; current: number; results: Result[] };
};
type Row = { key: string; item: any; target: Target; state: 'checking' | 'excluded' | 'warning' | 'ready'; note: string; selected: boolean };

const identity = (target: { namespace: string; name: string }) => target.namespace + '/' + target.name;
const describe = (r: Result) => r.success ? 'Succeeded' : r.skipped ? 'Skipped' : 'Failed';
const message = (e: unknown) => diagnosticText(e instanceof Error ? e.message : String(e));

export default function BulkActionModal(props: Props) {
    return props.isOpen ? <Review {...props}/> : null;
}

function Review({ items, kind, action, actionLabel, customResource, onClose, onConfirm, onPause, onResume, onExportYaml, progress }: Props) {
    const { currentContext } = useK8s();
    const [context] = useState(currentContext);
    const [batch, setBatch] = useState<Row[]>(() => items.map(item => {
        const { namespace = '', name } = item.metadata;
        const target: Target = { context, kind, action, namespace, name, uid: selectedUid(item), ...customResource,
            ...(kind === 'HelmRelease' ? { revision: item.revision, updated: item.updated } : {}) };
        return { key: identity(target), item, target, state: 'checking' as const, note: '', selected: false };
    }).sort((a,b) => a.key.localeCompare(b.key)));
    const [rows, setRows] = useState(batch);
    const [step, setStep] = useState<'review' | 'confirm' | 'results'>('review');
    const [delay, setDelay] = useState(0);
    const [notice, setNotice] = useState('');
    const [saving, setSaving] = useState(false);
    const backup = useRef<AbortController | null>(null);
    const execution = useRef<AbortController | null>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const stale = !context || currentContext !== context;
    const running = progress.status === 'inProgress' || progress.status === 'paused';
    const selected = rows.filter(row => row.selected && (row.state === 'ready' || row.state === 'warning'));
    const checking = rows.filter(row => row.state === 'checking').length;
    const excluded = rows.filter(row => row.state === 'excluded').length;
    const latest = new Map(progress.results.map(result => [identity(result), result]));
    const failed = batch.filter(row => {
        const result = latest.get(row.key);
        return result && !result.success && !result.skipped;
    });
    const success = Array.from(latest.values()).filter(r => r.success).length;
    const skipped = Array.from(latest.values()).filter(r => r.skipped).length;
    const locked = stale || running || saving || !!checking || !selected.length;
    const close = () => { if (!running && !saving) onClose(); };

    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => {
            el.close();
            backup.current?.abort();
            execution.current?.abort();
        };
    }, []);

    useEffect(() => {
        if (stale) {
            backup.current?.abort();
            execution.current?.abort();
            return;
        }
        let stopped = false;
        let cursor = 0;
        // Limit simultaneous authorization and identity reads on a large selection.
        async function worker() {
            while (!stopped && cursor < batch.length) {
                const row = batch[cursor++];
                const update = (state: Row['state'], note: string) => {
                    if (!stopped) setRows(prev => prev.map(r => r.key === row.key ? { ...r, note, state, selected: state === 'ready' } : r));
                };
                try {
                    const warning = await CheckBulkTarget(row.target);
                    if (typeof warning !== 'string') throw new Error('Target check unavailable');
                    update(warning ? 'warning' : 'ready', warning || 'Ready');
                } catch (error) { update('excluded', message(error)); }
            }
        }
        for (let n = 0; n < 4; n++) queueMicrotask(() => { void worker(); });
        return () => { stopped = true; };
    }, [batch, stale]);

    function reviewAgain(next: Row[]) {
        const fresh = next.map(row => ({ ...row, state: 'checking' as const, note: '', selected: false }));
        setRows(fresh);
        setBatch(fresh);
        setNotice('');
        setStep('review');
    }
    async function execute() {
        if (locked || step !== 'confirm' || execution.current) return;
        execution.current = new AbortController();
        setStep('results');
        setNotice('');
        try {
            await onConfirm(selected.map(r => r.item), delay * 1000, selected.map(r => r.target), execution.current.signal);
        } catch (error) { setNotice(message(error)); }
        finally { execution.current = null; }
    }
    async function save() {
        if (!onExportYaml || locked) return;
        const controller = new AbortController();
        backup.current = controller;
        setSaving(true);
        setNotice('Preparing backup…');
        try {
            await onExportYaml(selected.map(r => r.item), { signal: controller.signal,
                onProgress: (n: number, total: number) => setNotice(`Preparing ${n} of ${total}`) });
            setNotice(controller.signal.aborted ? 'Backup cancelled' : 'Backup request finished');
        } catch (error) { setNotice(message(error)); }
        finally { setSaving(false); backup.current = null; }
    }
    async function copy() {
        try {
            await navigator.clipboard.writeText([context + ' · ' + kind + ' · ' + actionLabel,
                ...progress.results.map(r => `${r.attempt ?? 1}  ${describe(r)}  ${identity(r)}  ${diagnosticText(r.message)}`)].join('\n'));
            setNotice('Results copied');
        } catch { setNotice('Clipboard unavailable'); }
    }

    const visible = step === 'confirm' ? selected : rows;
    return <dialog ref={dialog} aria-label="Bulk action" className="workspace-dialog bulk-review"
        onCancel={e => { e.preventDefault(); if (step === 'confirm') setStep('review'); else close(); }}>
        <header><h2>{actionLabel} · {kind === 'CustomResource' ? customResource?.resource : kind}</h2>
            <span>{context}</span>
            <button disabled={running || saving} onClick={close} aria-label="Close bulk action"><XMarkIcon/></button>
        </header>
        {stale && <p className="inspection-danger px-4">Context changed. Remaining actions stopped.</p>}
        {step !== 'results' ? <>
            <div className="draft-target">
                <strong>{step === 'confirm' ? 'Confirm' : 'Review'} {selected.length} of {rows.length}</strong>
                {checking > 0 && <span>Checking {checking}…</span>}
                {!!excluded && <span>{excluded} excluded</span>}
                {action === 'delete' && <span className="inspection-danger">Permanent deletion. This cannot be undone.</span>}
            </div>
            <div className="bulk-items">
                <ResultTable title="Targets grouped by namespace" rows={visible} headers={['Include','Namespace','Name','Identity','Review']} render={row => (
                    <tr key={row.key}>
                        <td><input type="checkbox" aria-label={`Include ${row.key}`} checked={row.selected}
                            disabled={step === 'confirm' || saving || row.state === 'checking' || row.state === 'excluded'}
                            onChange={() => setRows(prev => prev.map(r => r.key === row.key ? { ...r, selected: !r.selected } : r))}/></td>
                        <td>{row.target.namespace || 'Cluster'}</td><td className="wrap">{row.target.name}</td>
                        <td className="wrap"><code>{row.target.uid || 'Revision ' + row.target.revision}</code></td>
                        <td className={'wrap ' + (row.state === 'ready' ? 'inspection-good' : 'inspection-warning')}>
                            {row.state === 'excluded' && 'Excluded · '}{row.note || 'Checking…'}</td>
                    </tr>)}/>
            </div>
            {rows.length > 1 && <label className="inspection-line px-4 py-2">Delay between actions
                <input type="range" min={0} max={10} step={0.5} value={delay} disabled={saving || step === 'confirm'}
                    onChange={e => setDelay(Number(e.target.value))}/> {delay.toFixed(1)} s
            </label>}
        </> : <>
            <div className="draft-target" role="status">
                <strong>{running ? (progress.status === 'paused' ? 'Paused' : 'Running') : 'Results'} · {progress.current} / {progress.total}</strong>
                <span>{success} succeeded · {latest.size - success - skipped} failed · {skipped} skipped</span>
            </div>
            <progress className="w-full" value={progress.current} max={Math.max(progress.total,1)}/>
            <div className="bulk-items">
                <ResultTable title="Action results" headers={['Attempt','Namespace','Name','Result','Message']} rows={progress.results}
                    empty="Waiting for the first result…" render={(result, i) => <tr key={i}>
                        <td>{result.attempt ?? 1}</td><td>{result.namespace || 'Cluster'}</td><td className="wrap">{result.name}</td>
                        <td className={result.success ? 'inspection-good' : 'inspection-warning'}>{describe(result)}</td>
                        <td className="wrap">{diagnosticText(result.message)}</td>
                    </tr>}/>
            </div>
        </>}
        <footer className="flex-wrap">
            <span role="status">{notice}</span>
            {saving ? <button onClick={() => backup.current?.abort()}>Cancel backup</button> : step === 'results' ? <>
                <button onClick={copy} disabled={!progress.results.length}>Copy results</button>
                {running && onPause && onResume && <button onClick={progress.status === 'paused' ? onResume : onPause}>
                    {progress.status === 'paused' ? 'Resume' : 'Pause'}
                </button>}
                {!running && failed.length > 0 && <button disabled={stale} onClick={() => reviewAgain(failed)}>Review failed ({failed.length})</button>}
                {!running && <button className="workspace-primary" onClick={close}>Done</button>}
            </> : <>
                <button onClick={close}>Cancel</button>
                {step === 'review' ? <>
                    {!checking && !!excluded && <button disabled={stale} onClick={() => reviewAgain(batch)}>Recheck</button>}
                    {onExportYaml && <button onClick={save} disabled={locked}>{kind === 'HelmRelease' ? 'Backup values' : 'Backup YAML'}</button>}
                    <button className="workspace-primary" disabled={locked} onClick={() => setStep('confirm')}>Review {selected.length}</button>
                </> : <>
                    <button onClick={() => setStep('review')}>Edit selection</button>
                    <button className={action === 'delete' ? 'bulk-danger' : 'workspace-primary'} disabled={locked} onClick={execute}>
                        {actionLabel} {selected.length}
                    </button>
                </>}
            </>}
        </footer>
    </dialog>;
}
