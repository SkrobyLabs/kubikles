import React, { useEffect, useRef, useState } from 'react';
import { BellIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useK8s, useNotification } from '~/context';
import type { PodAlert } from '~/lib/podAlerts';
import { requestOpenLocal } from '~/lib/links/bus';
import { PinObservation, useEvidence, utcTime } from './Evidence';

function observation(item: PodAlert) {
    return { context: item.context, name: item.name, namespace: item.namespace, uid: item.uid,
        kind: 'Pod', source: 'Pod alert', at: item.at, text: item.message };
}

export function NotificationInbox() {
    const { currentContext } = useK8s();
    const { alerts, readAlerts, dismissAlerts } = useNotification();
    const { mark } = useEvidence();
    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState('');
    const [copy, setCopy] = useState('');
    const dialog = useRef<HTMLDialogElement>(null);
    const count = alerts.filter(g => g.unread).length;
    useEffect(() => {
        if (!open) return;
        const el = dialog.current!;
        el.showModal();
        el.querySelector<HTMLButtonElement>('.alert-open')?.focus();
        return () => el.close();
    }, [open]);
    const visible = alerts.filter(({ latest: a, history }) =>
        [a.context, a.namespace, a.name, a.reason, ...history.map(h => h.message)].join(' ').toLowerCase().includes(filter.toLowerCase().trim()));

    function inspect(item: PodAlert, key: string) {
        readAlerts(key);
        setOpen(false);
        mark(observation(item));
        requestOpenLocal({ target: 'tab', cluster: { context: item.context }, namespaces: [item.namespace],
            view: 'pods', resource: { kind: 'Pod', name: item.name, namespace: item.namespace, uid: item.uid }, action: 'details' });
    }
    return <>
        <button type="button" className="strip-button no-drag" onClick={() => { setFilter(''); setCopy(''); setOpen(true); }}
            aria-label={`Notifications, ${count} unread`} title="Pod notifications">
            <BellIcon /> {count || null}
        </button>
        {open && <dialog ref={dialog} className="workspace-dialog evidence-dialog no-drag" aria-label="Pod notifications"
            onCancel={e => { e.preventDefault(); setOpen(false); }}>
            <header>
                <h2>Pod notifications</h2><span>{count} unread · This session</span>
                <button onClick={() => setOpen(false)} aria-label="Close notifications"><XMarkIcon /></button>
            </header>
            <div className="inspection-line p-3">
                <input type="search" className="workspace-filter min-w-0 flex-1" aria-label="Search alerts"
                    value={filter} onChange={e => setFilter(e.target.value)} placeholder="Cluster, namespace, pod or reason"
                    onKeyDown={e => { if (e.key === 'Enter' && visible.length) inspect(visible[0].latest, visible[0].key); }}/>
                <button disabled={!count} onClick={() => readAlerts()}>Mark all read</button>
            </div>
            <div className="evidence-items">
                {!alerts.length && <p>Enable the bell on a filtered Pods list to track restarts and replacements. Shift-click the bell to choose a sound and limit how often it plays.</p>}
                {!!alerts.length && !visible.length && <p>No alerts match this search.</p>}
                {visible.map(({ key, latest: a, count, unread, history }) => <article key={key}>
                    <div className="inspection-line">
                        <strong className={unread ? 'text-primary' : ''}>{a.reason === 'restart' ? 'Restart' : 'Redeploy'} × {count}</strong>
                        <span>{a.context} / {a.namespace}</span>
                        {history[0].reason === 'ready' && <span className="inspection-good" title={utcTime(history[0].at)}>Ready observed</span>}
                        <button className="ml-auto" aria-label={`Dismiss ${a.name} notifications`} onClick={() => dismissAlerts(key)}><XMarkIcon /></button>
                    </div>
                    <button className="text-left alert-open" onClick={() => inspect(a, key)} title="Open pod and mark this time">{a.message}</button>
                    <div className="inspection-line text-xs">
                        <time>{utcTime(a.at)}</time>
                        <PinObservation value={observation(a)} label="Pin alert"/>
                        <button onClick={async () => {
                            try {
                                await navigator.clipboard.writeText([a.context, a.namespace, a.name, a.uid, ...history.map(h => utcTime(h.at) + ' ' + h.message)].join('\n'));
                                setCopy('Copied alert history');
                            } catch { setCopy('Clipboard unavailable'); }
                        }}>Copy</button>
                    </div>
                    {history.length > 1 && <details>
                        <summary>Recent observations ({history.length})</summary>
                        {history.map((h, i) => <button key={i} className="block text-left" onClick={() => inspect(h, key)}>{utcTime(h.at)} · {h.message}</button>)}
                    </details>}
                </article>)}
            </div>
            <footer><span role="status">{copy || 'Up to 100 groups · 20 recent observations each'}</span>
                <button disabled={!currentContext} onClick={() => {
                    setOpen(false);
                    requestOpenLocal({ target: 'view', cluster: { context: currentContext }, view: 'pods' });
                }}>Open Pods</button>
            </footer>
        </dialog>}
    </>;
}
