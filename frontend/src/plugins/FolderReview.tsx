import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeftIcon, ArrowPathIcon } from '@heroicons/react/24/outline';
import { ApplyLocalPluginRescan, PreviewLocalPluginRescan } from 'wailsjs/go/app/App';
import type { app } from 'wailsjs/go/models';
import { usePluginPreferences } from './PluginHost';
import { contribution, disableEffect, permissionInfo, pluginSource } from './pluginSettingsModel';
import type { PluginStatus } from './runtime';

type Change = { before?: PluginStatus; after?: PluginStatus; label: string };

function compare(scan: app.LocalPluginScan) {
    const before = new Map((scan.before ?? []).map(plugin => [plugin.id, plugin]));
    const after = new Map((scan.after ?? []).map(plugin => [plugin.id, plugin]));
    const changes: Change[] = [];
    let unchanged = 0;
    for (const id of new Set([...before.keys(), ...after.keys()])) {
        const a = before.get(id), b = after.get(id);
        const label = !a ? 'Added' : !b ? 'Removed' : a.local?.revision !== b.local?.revision ? 'Changed'
            : a.local?.file !== b.local?.file ? 'Moved'
            : a.local?.previousVersion !== b.local?.previousVersion ? 'Recovery changed'
            : a.active !== b.active || a.enabled !== b.enabled || a.readOnlyReason !== b.readOnlyReason ? 'Status changed' : '';
        if (label) changes.push({ before: a, after: b, label });
        else unchanged++;
    }
    return { changes, unchanged };
}

function ScanItem({ before, after, label }: Change) {
    const plugin = (after ?? before)!;
    const grants = Object.entries(after?.permissions ?? {});
    const closing = before?.active && (!after?.active || before.local?.revision !== after.local?.revision);
    return <li>
        <span className="plugin-change">{label}</span>
        <div>
            <strong className="text-text font-medium">{plugin.name}</strong> · {pluginSource(plugin)} · {contribution(plugin)}
            <p>{before?.local?.file && before.local.file !== after?.local?.file && after ? before.local.file + ' → ' : ''}
                <code>{plugin.local?.file}</code></p>
            {before?.local?.revision !== after?.local?.revision && <p>
                SHA-256 · <code>{before?.local?.revision.slice(0, 12) ?? '—'} → {after?.local?.revision.slice(0, 12) ?? '—'}</code>
            </p>}
            {after ? <>
                <p>{after.active ? 'Active' : after.enabled ? 'Inactive' : 'Disabled'}
                    {grants.length > 0 && ' · ' + grants.map(([id, allowed]) =>
                        permissionInfo(id).label + (allowed ? ' on' : ' off')).join(' · ')}</p>
                {after.readOnlyReason && <p className="plugin-warning">{after.readOnlyReason}</p>}
                {after.unavailableReason && <p className="plugin-warning">{after.unavailableReason}</p>}
            </> : <p>Removed from the installed list. Local grants will be cleared.</p>}
            {label === 'Recovery changed' && <p>{after?.local?.previousVersion
                ? 'Available version · ' + after.local.previousVersion : 'Previous copy unavailable'}</p>}
            {closing && <p className="plugin-warning">{disableEffect(before.id, before.local)}</p>}
            <details className="plugin-technical"><summary>Technical details</summary>
                <p>Plugin ID · <code>{plugin.id}</code></p>
                {before && <p>Current SHA-256 · <code>{before.local?.revision}</code></p>}
                {after && <p>Proposed SHA-256 · <code>{after.local?.revision}</code></p>}
            </details>
        </div>
    </li>;
}

export default function FolderReview({ initial, readOnlyReason, back, applied }: {
    initial: app.LocalPluginScan; readOnlyReason?: string; back: () => void; applied: () => void;
}) {
    const { saving, update } = usePluginPreferences();
    const [scan, setScan] = useState(initial);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');
    const panel = useRef<HTMLElement>(null);
    const { changes, unchanged } = compare(scan);
    const busy = !!saving || checking;
    useLayoutEffect(() => {
        panel.current?.focus({ preventScroll: true });
        panel.current?.scrollIntoView({ block: 'start' });
    }, [scan]);

    async function refresh() {
        if (busy) return;
        setChecking(true);
        try {
            setScan(await PreviewLocalPluginRescan());
            setError('');
        } catch (err) {
            setError(String(err));
        } finally {
            setChecking(false);
        }
    }

    async function apply() {
        if (busy || error || readOnlyReason || !scan.fingerprint) return;
        try {
            await update('@rescan', () => ApplyLocalPluginRescan(scan.fingerprint));
            applied();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        }
    }

    return <section ref={panel} className="plugin-install plugin-details" aria-label="Review folder rescan" tabIndex={-1}
        data-escape-scope onKeyDown={event => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            event.preventDefault();
            if (!busy) back();
        }}>
        <button type="button" className="plugin-back" disabled={busy} onClick={back}>
            <ArrowLeftIcon className="size-4" aria-hidden />Back
        </button>
        <h4 className="text-base font-semibold text-text">Review folder rescan</h4>
        <code className="block mt-1">{scan.folder}</code>
        <p className="my-3" role="status">{changes.length} changed · {unchanged} unchanged · {scan.problems?.length ?? 0} problems</p>
        {scan.problems?.map((problem, index) => <p className="plugin-warning mb-2" key={index}>{problem}</p>)}
        {!!changes.length && <ul className="plugin-scan-list">
            {changes.map(change => <ScanItem key={(change.after ?? change.before)!.id} {...change} />)}
        </ul>}
        {readOnlyReason && <p className="plugin-warning my-2">{readOnlyReason}</p>}
        {error && <p role="alert" className="plugin-error my-2">{error}</p>}
        <div className="plugin-install-footer">
            <p className="flex-1 min-w-48">New and changed imports start disabled with all grants off.</p>
            <button className="plugin-action" type="button" aria-disabled={busy} onClick={refresh}>
                <ArrowPathIcon className="size-4" aria-hidden />{checking ? 'Checking…' : 'Preview again'}
            </button>
            <button className="plugin-action plugin-primary" type="button" aria-disabled={busy}
                disabled={!!error || !!readOnlyReason || !scan.fingerprint} onClick={apply}>
                {saving === '@rescan' ? 'Applying…' : 'Apply rescan'}
            </button>
        </div>
    </section>;
}
