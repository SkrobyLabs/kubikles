import React from 'react';
import { ListPDBs, ListHPAs, ListResourceQuotas } from 'wailsjs/go/app/App';
import { getPodResourceRequests } from '~/utils/resourceQuantities';
import { quotaRows } from './observations';
import { amount } from './policy';
import { labelsMatch } from './placement';
import { ReadNotice, useRelated } from './related';

export function ScalePreview({ workload, kind, current, desired }: {
    workload: any; kind: string; current: number; desired: number;
}) {
    const { namespace, name, uid } = workload.metadata;
    const template = workload.spec?.template;
    const budget = useRelated<any[]>('scale/budgets/' + uid, !!namespace, () => ListPDBs('', namespace));
    const quota = useRelated<any[]>('scale/quotas/' + uid, !!namespace, () => ListResourceQuotas('', namespace));
    const hpa = useRelated<any[]>('scale/hpas/' + uid, !!namespace, () => ListHPAs('', namespace));
    const matching = (budget.value || []).filter(p => p.metadata.namespace === namespace &&
        labelsMatch(template?.metadata?.labels, p.spec?.selector));
    const autoscalers = (hpa.value || []).filter(h => h.metadata.namespace === namespace &&
        h.spec?.scaleTargetRef?.name === name && h.spec?.scaleTargetRef?.kind === kind);
    const requests = getPodResourceRequests(template || {});
    const delta = desired - current;
    const estimates: Record<string, number> = { cpu: requests.cpuMillis / 1000, memory: requests.memBytes, pods: 1 };
    const missing = !template?.spec?.containers?.length;
    const limits = quota.value?.filter(q => q.metadata.namespace === namespace).flatMap(quotaRows)
        .filter(r => ['pods', 'cpu', 'memory', 'requests.cpu', 'requests.memory'].includes(r.key));
    return <div>
        <div className="inspection-grid">
            {['cpu', 'memory'].map(key => <div className="inspection-stat" key={key}>
                {key === 'cpu' ? 'CPU' : 'Memory'} request change
                <b>{missing ? 'Unknown' : (estimates[key] * delta > 0 ? '+' : '') + amount(key, estimates[key] * delta)}</b>
                {!missing && <small>{amount(key, estimates[key])} per replica</small>}
            </div>)}
        </div>
        <p className="inspection-message">Template estimate. Admission defaults, scoped quotas and rollout overlap may change actual requests.</p>
        <ReadNotice state={quota} resource="quota headroom" />
        {limits?.length === 0 && <p className="inspection-message">No matching CPU, memory or pod quota reported.</p>}
        {!!limits?.length && <div className="inspection-table"><table aria-label="Projected quota headroom">
            <thead><tr><th>Quota</th><th>Resource</th><th>Remaining</th><th>After scale</th></tr></thead>
            <tbody>{limits.map(r => {
                const projected = r.remaining == null || (missing && r.key !== 'pods') ? null :
                    r.remaining - delta * estimates[r.key.replace('requests.', '')];
                const scoped = r.quota.spec?.scopes?.length || r.quota.spec?.scopeSelector;
                return <tr key={r.quota.metadata.uid + r.key}>
                    <td className="wrap">{r.quota.metadata.name}{scoped ? ' · scoped' : ''}</td>
                    <td>{r.key}</td><td>{amount(r.key, r.remaining)}</td>
                    <td className={projected != null && projected < 0 ? 'inspection-danger' : ''}>
                        {amount(r.key, projected)}{scoped ? ' if applicable' : ''}</td>
                </tr>;
            })}</tbody>
        </table></div>}
        <ReadNotice state={hpa} resource="autoscalers" />
        {autoscalers.map(h => <p className="inspection-message warning" key={h.metadata.uid}>
            Autoscaler {h.metadata.name} may override this change · range {h.spec.minReplicas ?? 1} to {h.spec.maxReplicas}.
        </p>)}
        <ReadNotice state={budget} resource="disruption budgets" />
        {matching.map(p => <p key={p.metadata.uid} className="inspection-message warning">
            Budget {p.metadata.name} · {p.status?.disruptionsAllowed ?? 'unknown'} disruptions allowed · {p.status?.desiredHealthy ?? 'unknown'} healthy required.
            {p.spec?.minAvailable != null ? ' Minimum available ' + p.spec.minAvailable : ' Maximum unavailable ' + p.spec?.maxUnavailable}.
            Scaling down can reduce availability even with a budget.
        </p>)}
        {workload.metadata.ownerReferences?.filter((o: any) => o.controller).map((o: any) =>
            <p key={o.uid} className="inspection-message warning">{o.kind} {o.name} controls this workload and may reset the count.</p>)}
    </div>;
}
