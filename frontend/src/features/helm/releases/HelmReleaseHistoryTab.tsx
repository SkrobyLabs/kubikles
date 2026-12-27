import { usePluginPermission } from '~/plugins/PluginHost';
import React, { useState, useEffect, useCallback } from 'react';
import { CheckCircleIcon, XCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import yaml from 'js-yaml';
import { ReadNotice, useRelated } from '~/components/shared/inspection/related';
import { Artifact, ChangeReview } from './ChangeReview';
import { rendering, maskedValues, maskedNotes } from './manifestReview';
import { GetHelmReleaseRevision, GetHelmReleaseHistory, RollbackHelmRelease } from 'wailsjs/go/app/App';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { useNotification } from '~/context';
import Logger from '~/utils/Logger';
import { useCompletionPolling } from '~/hooks/useCompletionPolling';

const formatDate = (timestamp: any) => {
    if (!timestamp) return '-';
    const date = new Date(timestamp);
    return date.toLocaleString();
};

const getStatusIcon = (status: any) => {
    const statusLower = status?.toLowerCase() || '';
    if (statusLower === 'deployed') {
        return <CheckCircleIcon className="h-4 w-4 text-green-400" />;
    } else if (statusLower === 'failed') {
        return <XCircleIcon className="h-4 w-4 text-red-400" />;
    } else if (statusLower === 'superseded') {
        return <ExclamationTriangleIcon className="h-4 w-4 text-gray-400" />;
    }
    return null;
};

export default function HelmReleaseHistoryTab({ release, isStale, refreshKey = 0 }: any) {
    const canWrite = usePluginPermission('helm', 'helm.releases.write');
    const { currentContext, lastRefresh, triggerRefresh } = useK8s();
    const { openModal, closeModal } = useUI();
    const { addNotification } = useNotification();
    const [chosen, choose] = useState<number>();
    const [history, setHistory] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<any>(null);

    // A failed latest revision can be rolled back to its deployed predecessor.
    const currentRevision = history[0]?.revision || release?.revision || 0;

    // Fetch history function
    const fetchHistory = useCallback(async (isCurrent: () => boolean = () => true) => {
        if (!currentContext || !release || isStale) return;

        setLoading(true);
        setError(null);
        try {
            Logger.info("Fetching Helm release history", { namespace: release.namespace, name: release.name }, 'helm');
            const data = await GetHelmReleaseHistory(release.namespace, release.name);
            if (isCurrent()) setHistory([...(data || [])].sort((a, b) => b.revision - a.revision));
        } catch (err: any) {
            Logger.error("Failed to fetch Helm release history", err, 'helm');
            if (isCurrent()) setError(err.message || String(err));
        } finally {
            if (isCurrent()) setLoading(false);
        }
    }, [currentContext, release, isStale]);

    // Fetch on mount and when dependencies change
    useEffect(() => {
        let current = true;
        fetchHistory(() => current);
        return () => { current = false; };
    }, [fetchHistory, lastRefresh, refreshKey]);
    useCompletionPolling(!isStale, fetchHistory, [fetchHistory]);

    const handleRollback = (revision: any) => {
        openModal({
            pluginId: 'helm',
            title: `Rollback to Revision ${revision}?`,
            content: `Roll back ${currentContext} / ${release.namespace} / ${release.name} to revision ${revision}? Helm will create a new revision and may execute hooks.`,
            confirmText: 'Rollback',
            confirmStyle: 'primary',
            onConfirm: () => {
                // Close modal immediately - operation runs in background
                closeModal();

                // Show in-progress notification
                addNotification({
                    type: 'info',
                    title: 'Rollback started',
                    message: `Rolling back "${release.name}" to revision ${revision}...`,
                    duration: 3000
                });

                Logger.info("Rolling back Helm release", { namespace: release.namespace, name: release.name, revision }, 'helm');

                // Run rollback asynchronously without blocking
                RollbackHelmRelease(release.namespace, release.name, revision)
                    .then(() => {
                        Logger.info("Rollback successful", undefined, 'helm');
                        addNotification({
                            type: 'success',
                            title: 'Rollback complete',
                            message: `"${release.name}" rolled back to revision ${revision}`
                        });
                        // Refresh history immediately to show new revision
                        choose(undefined);
                        triggerRefresh();
                    })
                    .catch((err: any) => {
                        Logger.error("Failed to rollback", err, 'helm');
                        addNotification({
                            type: 'error',
                            title: 'Rollback failed',
                            message: err?.message || String(err)
                        });
                    });
            }
        });
    };

    if (loading && history.length === 0) {
        return (
            <div className="flex items-center justify-center h-full text-gray-400">
                Loading history...
            </div>
        );
    }

    if (error) {
        return (
            <div className="flex items-center justify-center h-full text-red-400">
                {error}
            </div>
        );
    }

    if (history.length === 0) {
        return (
            <div className="flex items-center justify-center h-full text-gray-500">
                No history available
            </div>
        );
    }

    const selected = history.find(h => h.revision === chosen) || history[0];
    const previous = history.find(h => h.revision < selected.revision);
    return <div className="helm-revisions">
        <nav aria-label="Recorded revisions">
            {history.map(h => <button type="button" key={h.revision}
                aria-current={h.revision === selected.revision || undefined}
                onClick={() => choose(h.revision)}>
                <strong className="flex items-center gap-1">#{h.revision} {getStatusIcon(h.status)} {h.status}</strong>
                <span>{h.chart} {h.chartVersion}</span>
                <time>{formatDate(h.updated)}</time>
            </button>)}
        </nav>
        <Revision key={selected.revision} release={release} revision={selected} current={currentRevision}
            previous={previous?.revision} enabled={!isStale} canWrite={canWrite && !isStale && !loading}
            refresh={refreshKey} rollback={handleRollback} />
    </div>;
}

function Revision({ release, revision, previous, current, enabled, canWrite, refresh, rollback }: any) {
    const selected = revision.revision;
    const [tab, select] = useState(revision.status === 'failed' && previous ? 'Compare' : 'Manifest');
    const rollbackMode = tab === 'Rollback preview';
    const base = rollbackMode ? current : previous;
    const diff = tab === 'Compare' || rollbackMode;
    const load = async (version: number) => {
        const detail = await GetHelmReleaseRevision(release.namespace, release.name, version);
        if (detail?.revision !== version || detail.name !== release.name || detail.namespace !== release.namespace) {
            throw new Error('The returned release does not match the selected revision.');
        }
        return detail;
    };
    const key = `${release.namespace}/${release.name}/${refresh}/`;
    const artifact = useRelated<any>(key + selected, enabled, () => load(selected));
    const other = useRelated<any>(key + base, !!base && diff && enabled && base !== selected, () => load(base));
    const value = artifact.value;
    const manifest = React.useMemo(() => rendering(value?.manifest || '', release.namespace), [value, release.namespace]);
    const hooks = React.useMemo(() => rendering(value?.hooks || '', release.namespace), [value, release.namespace]);
    const sides = React.useMemo(() => [other.value, value].map(item => rendering(
        [item?.manifest, item?.hooks].filter(Boolean).join('\n---\n'), release.namespace)), [other.value, value, release.namespace]);
    const [computed, setComputed] = useState(false);
    const tabs = ['Manifest', 'Values', 'Notes', 'Hooks', ...(previous ? ['Compare'] : []), ...(current !== selected ? ['Rollback preview'] : [])];
    return <article>
        <div className="inspection-line">
            <h3>Revision {selected} · {revision.chart} {revision.chartVersion}</h3>
            <span>App {revision.appVersion || '—'}</span><span>{formatDate(revision.updated)}</span>
        </div>
        <p className="inspection-message">{maskedNotes(revision.description || '')}</p>
        <div className="object-tabs">
            {tabs.map(t => <button aria-pressed={tab === t} key={t} onClick={() => select(t)}>{t}</button>)}
        </div>
        <ReadNotice state={artifact} resource={'revision ' + selected} />
        {diff && <ReadNotice state={other} resource={'revision ' + base} />}
        {!!value?.unavailable?.length && <p className="inspection-message warning">Unavailable · {value.unavailable.join(', ')}</p>}
        {value && <>
            {diff && other.value && <>
                <div className="inspection-line"><h3>{rollbackMode ? 'Rollback' : 'Compare'} · #{base} → #{selected}</h3></div>
                {other.value.unavailable?.length > 0 && <p className="inspection-message warning">Incomplete baseline · {other.value.unavailable.join(', ')}</p>}
                <ChangeReview current={sides[0]} proposed={sides[1]} left={'#' + base} right={'#' + selected} />
                {rollbackMode && <>
                    <p className="inspection-message">Helm creates a new revision from this stored release. Review live workloads separately.</p>
                    <button type="button" className="workspace-control" disabled={!canWrite}
                        onClick={() => rollback(selected)}>Roll back to #{selected}…</button>
                </>}
            </>}
            {tab === 'Manifest' && <><p className="inspection-message">{manifest.issues.join(' ') || 'Sensitive fields masked'}</p><Artifact value={manifest.text} /></>}
            {tab === 'Values' && <>
                <label className="inspection-line"><input type="checkbox" checked={computed} onChange={e => setComputed(e.target.checked)} />Include computed defaults</label>
                <Artifact value={yaml.dump(maskedValues((computed ? value.computedValues : value.values) || {}))} />
            </>}
            {tab === 'Notes' && <Artifact value={maskedNotes(value.notes || '')} />}
            {tab === 'Hooks' && <><p className="inspection-message">{hooks.issues.join(' ')}</p><Artifact value={hooks.text} /></>}
        </>}
    </article>;
}
