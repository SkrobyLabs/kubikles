import React, { useState, useEffect, useRef } from 'react';
import { WrenchScrewdriverIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { GetDebugClusterConfig, SetDebugClusterConfig, ResetDebugCluster } from 'wailsjs/go/app/App';
import type { k8s } from 'wailsjs/go/models';
import { useK8s, useNotification } from '~/context';

type Config = k8s.DebugClusterConfig;
const fields: [keyof Config, string][] = [
    ['namespaces', 'Namespaces'], ['nodes', 'Nodes'], ['pods', 'Standalone pods'], ['deployments', 'Deployments'],
    ['services', 'Services'], ['configMaps', 'ConfigMaps'], ['secrets', 'Secrets'], ['statefulSets', 'StatefulSets'],
    ['daemonSets', 'DaemonSets'], ['jobs', 'Jobs'], ['replicaSets', 'Standalone ReplicaSets'],
];

// The generator also creates 8 policy/storage and 5 network/access kinds,
// with six fixtures of each kind and ten events in each namespace.
function estimate(cfg: Config) {
    const n = cfg.namespaces;
    const controllers = (cfg.deployments + cfg.statefulSets) * 3;
    const pods = n * (cfg.pods + controllers);
    const workload = n * (cfg.deployments * 2 + cfg.statefulSets + cfg.replicaSets + cfg.daemonSets + cfg.jobs);
    const extra = n * (10 + 6 * (8 + 5));
    const total = pods + n + cfg.nodes + workload + extra + n * (cfg.services + cfg.configMaps + cfg.secrets);
    return { pods, total, extra };
}

export default function DebugClusterPanel() {
    const [open, setOpen] = useState(false);
    return <>
        <button className="simulation-launch" onClick={() => setOpen(true)}>
            <WrenchScrewdriverIcon className="h-4 w-4"/> Configure simulation
        </button>
        {open && <Simulation onClose={() => setOpen(false)}/>}
    </>;
}

function Simulation({ onClose }: { onClose: () => void }) {
    const { currentContext, triggerRefresh } = useK8s();
    const { addNotification } = useNotification();
    const modal = useRef<HTMLDialogElement>(null);
    const [saved, setSaved] = useState<Config | null>(null);
    const [draft, setDraft] = useState<Config | null>(null);
    const [busy, setBusy] = useState(false);
    const [review, setReview] = useState<'reset' | 'apply' | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        const el = modal.current!;
        el.showModal();
        let active = true;
        queueMicrotask(() => {
            if (!active) return;
            GetDebugClusterConfig().then((config: Config) => {
                if (active) { setSaved(config); setDraft(config); }
            }).catch((e: unknown) => { if (active) setError(String(e)); });
        });
        return () => { active = false; el.close(); };
    }, []);

    const desired = review === 'reset' ? saved : draft;
    const next = desired && estimate(desired);
    const original = saved && estimate(saved);
    const valid = desired && next && fields.every(([key]) => Number.isSafeInteger(desired[key]) && desired[key] >= 0)
        && Number.isSafeInteger(next.total);
    const changed = draft && saved && fields.some(([key]) => draft[key] !== saved[key]);

    async function commit() {
        if (!review || !desired || !saved || !valid || busy || currentContext !== 'debug-cluster') return;
        setBusy(true);
        setError('');
        try {
            if (review === 'reset') await ResetDebugCluster();
            else await SetDebugClusterConfig(desired);
            const fresh = await GetDebugClusterConfig();
            setSaved(fresh);
            setDraft(fresh);
            setReview(null);
            triggerRefresh();
            addNotification({ title: 'Simulation rebuilt', message: `${estimate(fresh).total.toLocaleString()} sample objects in debug-cluster`, type: 'success' });
        } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
        finally { setBusy(false); }
    }

    return <dialog className="workspace-dialog simulation" ref={modal} aria-label="Simulation"
        onCancel={e => { e.preventDefault(); if (!busy) review ? setReview(null) : onClose(); }}>
        <header><h2>Simulation</h2><span>debug-cluster · Local sample data</span>
            <button aria-label="Close simulation" onClick={onClose} disabled={busy}><XMarkIcon/></button>
        </header>
        {error && <p className="inspection-message warning" role="alert">{error}</p>}
        {saved && draft && original && next && desired ? <>
            <div className="draft-target" aria-live="polite">
                {valid ? <>
                    <strong>{next.total.toLocaleString()} sample objects</strong>
                    <span>{next.pods.toLocaleString()} pods</span>
                    <span>{next.extra.toLocaleString()} events and supporting objects</span>
                </> : <span>Enter whole numbers of zero or more.</span>}
            </div>
            <div className="overflow-y-auto px-4 py-3">
                {review ? <>
                    <h3 className="font-semibold">{review === 'apply' ? 'Rebuild with edited counts?' : 'Reset using applied counts?'}</h3>
                    <p className="inspection-message">Replace all generated resources in {saved.namespaces} namespaces, including {saved.nodes} nodes and {original.pods} pods. Any manual changes to sample objects will be lost.</p>
                    {review === 'reset' && changed && <p className="inspection-message warning">Reset discards your unapplied count changes.</p>}
                    <div className="inspection-table"><table><thead><tr><th>Sample objects</th><th>Applied</th><th>After rebuild</th></tr></thead>
                        <tbody>{fields.map(([key,label],i) => <tr key={key}><td>{label}{i > 1 && ' per namespace'}</td>
                            <td>{saved[key]}</td><td className={saved[key] !== desired[key] ? 'text-primary' : ''}>{desired[key]}</td>
                        </tr>)}</tbody>
                    </table></div>
                </> : <>
                    <h3>Cluster size</h3>
                    {[fields.slice(0, 2), fields.slice(2)].map((group, i) => <React.Fragment key={i}>
                        {!!i && <h3>Per namespace</h3>}
                        <div className="draft-fields">{group.map(([key, label]) => <label key={key}>{label}
                            <input type="number" className="workspace-filter" min={0} step={1}
                                value={Number.isNaN(draft[key]) ? '' : draft[key]}
                                onChange={e => setDraft({ ...draft, [key]: e.target.valueAsNumber })}/>
                        </label>)}</div>
                    </React.Fragment>)}
                    <p className="inspection-message">Each deployment adds a ReplicaSet and three pods. Each StatefulSet adds three pods. Every namespace includes ten events and 78 policy, storage, network and access objects.</p>
                </>}
            </div>
            <footer className="flex-wrap">
                <span>Applied · {original.total.toLocaleString()} objects</span>
                {review ? <>
                    <button disabled={busy} onClick={() => setReview(null)}>Back to counts</button>
                    <button className="workspace-primary" disabled={busy || !valid} onClick={commit}>
                        {busy ? 'Rebuilding…' : review === 'reset' ? 'Reset simulation' : 'Apply counts'}
                    </button>
                </> : <>
                    <button onClick={() => setReview('reset')}>Review reset</button>
                    <button className="workspace-primary" disabled={!valid || !changed} onClick={() => setReview('apply')}>Review changes</button>
                </>}
            </footer>
        </> : !error && <p role="status" className="p-4">Loading counts…</p>}
    </dialog>;
}
