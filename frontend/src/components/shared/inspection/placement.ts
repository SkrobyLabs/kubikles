import { ready } from './observations';

type Labels = Record<string, string>;

// Return undefined for a selector we cannot evaluate. Callers can distinguish
// unknown placement from a confirmed mismatch with a hard requirement.
function matches(rule: any, fields: Labels): boolean | undefined {
    const { operator, key, values = [] } = rule;
    const present = Object.prototype.hasOwnProperty.call(fields, key);
    switch (operator) {
        case 'In': return present && values.includes(fields[key]);
        case 'NotIn': return !present || !values.includes(fields[key]);
        case 'Exists': return present;
        case 'DoesNotExist': return !present;
        case 'Gt':
        case 'Lt': {
            if (!present) return false;
            const v = Number(fields[key]), bound = Number(values[0]);
            if (![v, bound].every(Number.isSafeInteger) || !fields[key]) return undefined;
            return operator === 'Gt' ? v > bound : v < bound;
        }
        default: return undefined;
    }
}

function every(results: (boolean | undefined)[]) {
    return results.includes(false) ? false : results.includes(undefined) ? undefined : true;
}

export function labelsMatch(labels: Labels | undefined, selector: any): boolean | undefined {
    if (selector == null) return undefined;
    const actual = labels || {};
    return every([
        ...Object.entries(selector.matchLabels || {}).map(([key, value]) => actual[key] === value),
        ...(selector.matchExpressions || []).map((r: any) => matches(r, actual)),
    ]);
}

export function nodeMatches(node: any, spec: any) {
    const name = node.metadata?.name;
    if (spec?.nodeName && spec.nodeName !== name) return false;
    const labels = node.metadata?.labels || {};
    if (!labelsMatch(labels, { matchLabels: spec?.nodeSelector })) return false;
    const required = spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution;
    if (!required) return true;
    const results = (required.nodeSelectorTerms ?? []).map((term: any) => {
        const checks = [
            ...(term.matchExpressions ?? []).map((r: any) => matches(r, labels)),
            ...(term.matchFields ?? []).map((r: any) => r.key === 'metadata.name' ? matches(r, { 'metadata.name': name }) : undefined),
        ];
        return checks.length > 0 && every(checks);
    });
    return results.includes(true) ? true : results.includes(undefined) ? undefined : false;
}

export function pinnedNode(pod: any): string | undefined {
    if (pod.spec?.nodeName) return pod.spec.nodeName;
    const terms = pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms;
    if (terms?.length !== 1) return;
    const field = terms[0].matchFields?.find((r: any) =>
        r.key === 'metadata.name' && r.operator === 'In' && r.values?.length === 1);
    return field?.values[0];
}

export function daemonPlacement(node: any, pods: any[] | undefined, spec: any) {
    if (pods == null) return { state: 'Unknown', reason: 'Pod listing unavailable' };
    const current = pods.filter(p => !!p.spec?.nodeName && !p.metadata?.deletionTimestamp);
    const match = nodeMatches(node, spec);
    if (current.some(p => ready(p) === true)) return { state: 'Ready',
        reason: match === false ? 'Running despite a hard constraint mismatch' : 'Ready pod observed' };
    if (current.some(p => ready(p) === false || p.status?.phase === 'Failed')) return { state: 'Unavailable', reason: 'Assigned pod is not ready' };
    if (current.length) return { state: 'Unknown', reason: 'Pod readiness has not been reported' };
    if (pods.some(p => !p.spec?.nodeName && !p.metadata?.deletionTimestamp))
        return { state: 'Unscheduled', reason: 'Pod targets this node but has no binding' };
    if (!match && match !== undefined) return { state: 'Ineligible', reason: 'Hard node selector, name or affinity mismatch' };
    return { state: 'Unknown', reason: pods.length ? 'Only terminating pods observed' : 'No matching pod observed' };
}

export function ordinalSlots(set: any, pods: any[] | undefined, claims: any[] | undefined, offset: number, pageSize: number) {
    const start = set.spec?.ordinals?.start ?? 0;
    const total = set.spec?.replicas ?? 1;
    const templates: string[] = (set.spec?.volumeClaimTemplates || []).map((t: any) => t.metadata?.name).filter(Boolean);
    const byName = new Map(pods?.map(p => [p.metadata?.name, p]));
    const byClaim = new Map(claims?.map(c => [c.metadata?.name, c]));
    const slots = Array.from({ length: Math.min(pageSize, Math.max(total - offset, 0)) }, (_, index) => {
        const ordinal = start + offset + index;
        const name = set.metadata.name + '-' + ordinal;
        const pod = byName.get(name);
        const revision = pod?.metadata?.labels?.['controller-revision-hash'];
        const volumes = templates.map(t => {
            const ref = pod?.spec?.volumes?.find((v: any) => v.name === t)?.persistentVolumeClaim?.claimName;
            const claimName = ref || t + '-' + name;
            return { name: claimName, reported: !!ref, claim: byClaim.get(claimName) };
        });
        const state = !pods ? 'Unknown' : !pod ? 'Not found' : pod.metadata?.deletionTimestamp ? 'Terminating' :
            ready(pod) ? 'Ready' : ready(pod) === false ? 'Not ready' : pod.status?.phase || 'Unknown';
        return { ordinal, name, pod, state, volumes, revision };
    });
    return { start, total, slots };
}
