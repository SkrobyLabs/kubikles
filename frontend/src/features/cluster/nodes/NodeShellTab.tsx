import React, { useEffect, useRef, useState } from 'react';
import { LazyTerminal as Terminal } from '~/components/lazy';
import { CreateNodeDebugPod, CleanupNodeDebugPod, CheckShellTarget } from 'wailsjs/go/app/App';
import { useConfig, useK8s, useNotification } from '~/context';
import type { app } from 'wailsjs/go/models';
import { connectionSetting } from '~/utils/contextPreferences';
import { diagnosticText } from '~/utils/diagnosticText';

// Preset debug images
const PRESET_IMAGES = [
    { name: 'BusyBox', image: 'busybox:latest', description: 'Minimal Unix tools' },
    { name: 'Alpine', image: 'alpine:latest', description: 'Lightweight Linux' },
    { name: 'Netshoot', image: 'nicolaka/netshoot:latest', description: 'Network debugging tools' },
];

type Helper = app.NodeDebugPodResult;
type Stage = 'choose' | 'review' | 'creating' | 'waiting' | 'connected' | 'removing' | 'cleanup' | 'closed';
type Props = { nodeName: string; context: string; uid: string };

export default function NodeShellTab({ nodeName, context, uid }: Props) {
    const { getConfig } = useConfig();
    const { currentContext, connectionError, isConnecting } = useK8s();
    const { addNotification } = useNotification();
    const [image, setImage] = useState(() => String(connectionSetting(getConfig, context, 'nodeDebugImage') || 'alpine:latest'));
    const [stage, setStage] = useState<Stage>('choose');
    const [error, setError] = useState('');
    const [state, setState] = useState('');
    const [pod, setPod] = useState<Helper | null>(null);
    const helper = useRef<Helper | null>(null);
    const mounted = useRef(false);
    const pending = useRef(false);
    const generation = useRef(0);
    const stale = !uid || currentContext !== context || isConnecting || !!connectionError;

    // An unmounted tab can still receive a late creation result. Retain the
    // original UID and context for cleanup, even after the operator switches.
    async function remove(target: Helper) {
        if (pending.current) return;
        pending.current = true;
        if (mounted.current) setStage('removing');
        try {
            await CleanupNodeDebugPod(context, target.podName, target.uid);
            helper.current = null;
            if (mounted.current) setStage('closed');
        } catch (reason) {
            const message = diagnosticText(String(reason));
            if (mounted.current) {
                setError(message);
                setStage('cleanup');
            } else {
                addNotification({ title: 'Node helper cleanup failed', type: 'error', duration: 0,
                    message: `${context} / ${target.namespace} / ${target.podName} · ${message}`,
                    action: { label: 'Retry cleanup', onClick: () => void remove(target) } });
            }
        } finally { pending.current = false; }
    }
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            generation.current++;
            if (helper.current) void remove(helper.current);
        };
    }, []);
    useEffect(() => {
        if (stale && (stage === 'waiting' || stage === 'creating')) {
            generation.current++;
            setError('Context changed during setup. Review the target again.');
            if (helper.current) void remove(helper.current);
            else setStage('removing');
        }
    }, [stale, stage]);

    async function connect() {
        if (stale || stage !== 'review' || helper.current || !image.trim()) return;
        const run = ++generation.current;
        setStage('creating');
        setError('');
        setState('');
        try {
            const target = await CreateNodeDebugPod(context, nodeName, uid, image.trim());
            helper.current = target;
            if (mounted.current) setPod(target);
            if (run !== generation.current) { await remove(target); return; }
            setStage('waiting');
            const start = Date.now();
            while (run === generation.current && Date.now() - start < 60000) {
                const phase = await CheckShellTarget(context, target.namespace, target.podName, target.uid, 'shell');
                if (generation.current !== run) return;
                setState(phase);
                if (phase === 'Running') { setStage('connected'); return; }
                if (/^(Failed|Succeeded|Terminated)/.test(phase)) throw new Error('Helper stopped · ' + phase);
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            if (generation.current === run) throw new Error('Helper did not start within 60 seconds');
        } catch (reason) {
            if (generation.current !== run) {
                if (mounted.current && !helper.current) setStage('closed');
                return;
            }
            setError(diagnosticText(String(reason)));
            if (helper.current) await remove(helper.current);
            else setStage('closed');
        }
    }
    function disconnect(reason?: string) {
        generation.current++;
        if (reason) setError(diagnosticText(reason));
        if (helper.current) void remove(helper.current);
    }

    return <div className="host-session flex flex-col h-full">
        <div className="session-target">
            <span><strong>Privileged host shell</strong> · {context} / {nodeName}</span>
            {stage !== 'choose' && <code className="break-all">{image}</code>}
            {pod && <span>{pod.namespace} / {pod.podName}</span>}
        </div>
        {stage === 'connected' && pod ? <div className="min-h-0 flex-1">
            <Terminal namespace={pod.namespace} pod={pod.podName} podUID={pod.uid} context={context} container="shell"
                command="nsenter" onDisconnect={() => disconnect()} onEnd={(reason?: string) => disconnect(reason ?? 'Process exited')}/>
        </div> : <div className="min-h-0 flex-1 overflow-auto">
            <div className="max-w-2xl mx-auto p-4 space-y-3">
                {error && <p role="alert" className="inspection-message warning select-text">{error}</p>}
                {stage === 'choose' && <>
                    <h3 className="font-semibold">Choose a helper image</h3>
                    <div className="inspection-line">
                        {PRESET_IMAGES.map(preset => <button key={preset.name} className="workspace-control" aria-pressed={image === preset.image}
                            title={preset.description} onClick={() => setImage(preset.image)}>{preset.name}</button>)}
                    </div>
                    <label className="grid gap-1">Image or custom reference
                        <input className="data-field" autoComplete="off" spellCheck={false} value={image} onChange={e => setImage(e.target.value)}/>
                    </label>
                    <button className="workspace-control primary" disabled={stale || !image.trim()} onClick={() => setStage('review')}>Review host access</button>
                </>}
                {stage === 'review' && <>
                    <p className="inspection-message warning">This creates a privileged helper in default. It shares the node’s process, network and IPC namespaces. Commands run on the host.</p>
                    <p>Node UID <code>{uid}</code> · Disconnect or close the tab to request helper deletion.</p>
                    <div className="inspection-line">
                        <button className="workspace-control" onClick={() => setStage('choose')}>Change image</button>
                        <button className="workspace-control primary" disabled={stale} onClick={connect}>Create helper and connect</button>
                    </div>
                </>}
                <div role="status" className="inspection-line">
                    {stage === 'creating' && 'Creating helper…'}
                    {stage === 'waiting' && <>Scheduling helper · {state || 'Checking readiness…'}
                        <button className="workspace-control" onClick={() => disconnect()}>Cancel and clean up</button></>}
                    {stage === 'removing' && 'Requesting helper deletion…'}
                    {stage === 'cleanup' && <>Cleanup incomplete
                        <button className="workspace-control" onClick={() => { if (pod) { setError(''); void remove(pod); } }}>Retry cleanup</button></>}
                    {stage === 'closed' && <>
                        {pod ? 'Helper deletion accepted' : 'Session closed'}
                        <button className="workspace-control" onClick={() => { setError(''); setPod(null); setStage('choose'); }}>Back to target</button>
                    </>}
                </div>
            </div>
        </div>}
    </div>;
}
