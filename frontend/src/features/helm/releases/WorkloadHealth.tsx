import React, { useMemo } from 'react';
import { ListDeployments, ListStatefulSets, ListDaemonSets, ListJobs } from 'wailsjs/go/app/App';
import { useRelated, ReadNotice } from '~/components/shared/inspection/related';
import { ObjectLink } from '~/components/shared/inspection/ObjectLink';
import { ResultTable } from '~/components/shared/inspection/ResultTable';

const sources = { Deployment: ListDeployments, StatefulSet: ListStatefulSets, DaemonSet: ListDaemonSets, Job: ListJobs };
type Workload = { kind: string; item: any; ready: number | undefined; target: number | undefined; failed: boolean; matched: string };

function status(kind: string, item: any, matched: string): Workload {
    const spec = item.spec || {}, state = item.status || {};
    const failed = kind === 'Job' && state.conditions?.some((c: any) => c.type === 'Failed' && c.status === 'True');
    const target = kind === 'Job' ? spec.completions ?? 1 : kind === 'DaemonSet' ? state.desiredNumberScheduled : spec.replicas ?? 1;
    const ready = !item.status ? undefined : (kind === 'Job' ? state.succeeded : kind === 'DaemonSet' ? state.numberReady : state.readyReplicas) ?? 0;
    return { kind, item, ready, target, failed, matched };
}

export function useReleaseHealth(namespaces: string[], active: boolean, key: string | number) {
    const scope = namespaces.includes('*') ? [''] : namespaces;
    const read = useRelated(JSON.stringify([scope, key]), active, async () => {
        const index = new Map<string, Workload[]>();
        const unavailable: string[] = [];
        // One LIST per type and selected namespace, independent of release count.
        for (const ns of scope) {
            await Promise.all(Object.entries(sources).map(async ([kind, list]) => {
                try {
                    const items = await list('', ns);
                    for (const item of items || []) {
                        const meta = item.metadata || {};
                        const owner = meta.annotations?.['meta.helm.sh/release-name'];
                        const name = owner || meta.labels?.['app.kubernetes.io/instance'];
                        if (!name) continue;
                        const namespace = meta.annotations?.['meta.helm.sh/release-namespace'] || meta.namespace;
                        const id = namespace + '/' + name;
                        const workloads = index.get(id) || [];
                        workloads.push(status(kind, item, owner ? 'Helm annotation' : 'Instance label'));
                        index.set(id, workloads);
                    }
                } catch (error: any) {
                    const denied = /forbidden|denied|unauthorized|cannot list|40[13]/i.test(String(error));
                    unavailable.push((ns || 'All') + ' · ' + kind + (denied ? ' access denied' : ' unavailable'));
                }
            }));
        }
        return { index, unavailable };
    });
    return useMemo(() => {
        function rows(r: any) { return read.value?.index.get(r.namespace + '/' + r.name) || []; }
        return { ...read, rows, summary(r: any) {
            if (read.loading) return 'Checking…';
            if (!read.value) return 'Not checked';
            const group = rows(r);
            const issues = group.filter(w => w.failed || (w.ready != null && w.target != null && w.ready < w.target)).length;
            const partial = read.value.unavailable.length || group.some(w => w.ready == null || w.target == null);
            const text = issues ? issues + ' need attention' : !group.length ? 'No matches' :
                partial ? 'Readiness unknown' : group.length + ' ready or complete';
            return read.value.unavailable.length ? (group.length ? text + ' · partial' : 'Unknown · partial') : text;
        } };
    }, [read.value, read.loading, read.error]);
}

export function WorkloadHealth({ release, refresh }: { release: any; refresh: number }) {
    const state = useReleaseHealth([release.namespace], true, refresh);
    const rows = state.rows(release);
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Live workload health</h3>
            <span className="text-xs">{state.summary(release)}</span>
            <button className="inspection-link" onClick={state.reload}>Check again</button>
        </div>
        <ReadNotice state={state} resource="workloads" />
        <p className="inspection-message">Ready replicas or completed jobs in {release.namespace} now. Instance labels alone suggest an association.</p>
        {state.value?.unavailable.map(message => <p key={message} className="inspection-message warning">{message}</p>)}
        {state.value && <ResultTable rows={rows} title="Live workloads" headers={['Kind', 'Workload', 'Ready or completed', 'Match']}
            empty="No matching deployments, stateful sets, daemon sets or jobs were visible."
            render={w => <tr key={w.item.metadata.uid}>
                <td>{w.kind}</td><td><ObjectLink kind={w.kind} item={w.item} /></td>
                <td className={w.failed || (w.ready ?? Infinity) < (w.target ?? 0) ? 'inspection-warning' : ''}>
                    {w.failed ? 'Failed' : (w.ready ?? '—') + ' / ' + (w.target ?? '—')}
                </td><td>{w.matched}</td>
            </tr>} />}
    </section>;
}
