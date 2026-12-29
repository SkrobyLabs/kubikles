import React, { useEffect, useState } from 'react';
import { ExclamationTriangleIcon, ArrowPathIcon, ClipboardIcon } from '@heroicons/react/24/outline';
import { useContextTabs, useK8s, useUI } from '~/context';
import type { FrozenList } from '~/context/MainListContext';
import { diagnosticText, failureStage } from '~/utils/diagnosticText';
import { viewLabel } from '~/lib/links/kinds';
import { utcTime } from '../layout/Evidence';

const ContextManager = React.lazy(() => import('../layout/ContextManager'));

interface Props {
    error: { title: string; raw: string; message: string; suggestion?: string; at?: number };
    onRetry: () => void;
    isRetrying: boolean;
    snapshot?: FrozenList;
}

export default function ConnectionError({ error, onRetry, isRetrying, snapshot }: Props) {
    const { currentContext, refreshContextsIfChanged, selectedNamespaces } = useK8s();
    const { activeView } = useUI();
    const { windowContext, redock } = useContextTabs();
    const [manager, setManager] = useState(false);
    const [copy, setCopy] = useState('Copy error');
    const [now, setNow] = useState(Date.now);
    const [attempt, setAttempt] = useState(0);
    const [started, setStarted] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    useEffect(() => { setCopy('Copy error'); }, [error]);
    const stage = failureStage(error.raw);
    const elapsed = (ms: number) => Math.max(0, Math.floor((now-ms)/1000)) + 's';
    const raw = diagnosticText(error.raw);
    const scope = selectedNamespaces.includes('*') ? 'All namespaces' : selectedNamespaces.join(', ');
    async function handleCopy() {
        const message = [currentContext, stage, error.title, error.message, error.suggestion, raw].filter(Boolean).join('\n');
        try {
            await navigator.clipboard.writeText(diagnosticText(message));
            setCopy('Copied');
        } catch { setCopy('Clipboard unavailable'); }
    }
    return <section className="flex-1 overflow-auto bg-background p-5">
        <div className="inspection-line">
            <ExclamationTriangleIcon className="h-5 w-5 inspection-warning"/>
            <h3>Disconnected · {currentContext || 'No context'}</h3>
            {windowContext
                ? <button className="workspace-control" onClick={() => redock?.(windowContext)}>Redock in main window</button>
                : <button className="workspace-control" onClick={() => setManager(true)}>Switch context</button>}
            <button className="workspace-control primary" disabled={isRetrying} onClick={() => {
                setStarted(Date.now()); setAttempt(n => n + 1); onRetry();
            }}><ArrowPathIcon className={`h-4 w-4 ${isRetrying ? 'animate-spin' : ''}`}/>{isRetrying ? 'Retrying…' : 'Retry Connection'}</button>
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 mt-4 items-start">
            <section className="inspection-card">
                <div className="inspection-line"><h3>{stage}</h3><span role="status">
                    {isRetrying && started ? `Attempt ${attempt} · ${elapsed(started)}` :
                        `${error.at ? 'Failed ' + elapsed(error.at) + ' ago · ' : ''}Manual retry`}
                </span></div>
                <b>{diagnosticText(error.title)}</b><p className="text-sm break-all">{diagnosticText(error.message)}</p>
                {error.suggestion && <p className="inspection-message">{diagnosticText(error.suggestion)}</p>}
                <details>
                    <summary className="cursor-pointer text-sm">Show raw error</summary>
                    <pre className="text-xs whitespace-pre-wrap break-all p-2">{raw}</pre>
                </details>
                <div className="inspection-line"><button className="workspace-control" onClick={handleCopy}><ClipboardIcon className="h-4 w-4"/>{copy}</button>
                    <small>Known credential fields are masked.</small></div>
            </section>
            <section className="inspection-card">
                <div className="inspection-line"><h3>{viewLabel(activeView)} · {scope}</h3><b>Read only</b></div>
                {!snapshot ? <p>No previously loaded rows for this view and scope.</p> : <>
                    <p className="text-xs">Frozen · {utcTime(snapshot.at)} · {snapshot.rows.length} of {snapshot.count} rows</p>
                    <div className="inspection-table">
                        <table aria-label="Last loaded identities">
                            <thead><tr><th>Name</th><th>Namespace</th><th>Last status</th></tr></thead>
                            <tbody>{snapshot.rows.map((row, index) => <tr key={index}>
                                <td title={row.uid} className="wrap">{row.name}</td><td>{row.namespace || '—'}</td><td>{row.status}</td>
                            </tr>)}</tbody>
                        </table>
                    </div>
                </>}
                <p className="inspection-message">Reconnect to refresh the list. Open a current object to resume actions.</p>
            </section>
        </div>
        {manager && <React.Suspense fallback={<span role="status">Opening contexts…</span>}>
            <ContextManager onClose={() => setManager(false)} onContextsChanged={refreshContextsIfChanged} />
        </React.Suspense>}
    </section>;
}
