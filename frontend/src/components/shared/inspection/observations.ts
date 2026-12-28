// Kubernetes quantities use decimal, exponent or binary suffixes. Keep
// unknown values separate from zero for comparisons and headroom.
const factors: Record<string, number> = {
    '': 1, n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
    Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60,
};

export function quantity(raw: unknown): number | null {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw !== 'string') return null;
    const parts = raw.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([a-z]*)$/i);
    if (!parts) return null;
    const result = Number(parts[1]) * factors[parts[2]];
    return Number.isFinite(result) ? result : null;
}

export function quotaRows(quota: any) {
    const hard = { ...quota.spec?.hard, ...quota.status?.hard };
    return Object.keys(hard).map(key => {
        const observed = quota.status?.used?.[key];
        const limit = quantity(hard[key]), usage = quantity(observed);
        const remaining = limit == null || usage == null ? null : limit - usage;
        const fraction = remaining == null || limit == null ? null : limit > 0 ? remaining / limit : 0;
        return { key, hard: hard[key], used: observed, limit, usage, remaining, fraction, quota };
    });
}

export function byNamespace(items: any[] = []) {
    const grouped = new Map<string, any[]>();
    for (const item of items) {
        const ns = item.metadata?.namespace;
        if (!grouped.has(ns)) grouped.set(ns, []);
        grouped.get(ns)!.push(item);
    }
    return grouped;
}

export function belongsTo(item: any, owner: any, kind: string) {
    return !!item.metadata?.ownerReferences?.some((ref: any) => ref.kind === kind &&
        ref.name === owner.metadata?.name && (!owner.metadata?.uid || ref.uid === owner.metadata.uid) &&
        (!owner.metadata?.namespace || item.metadata?.namespace === owner.metadata.namespace));
}

export function ready(pod: any): boolean | null {
    const state = pod.status?.conditions?.find((c: any) => c.type === 'Ready')?.status;
    return state === 'True' ? true : state === 'False' ? false : null;
}

export function workloadConcern(kind: string, item: any): string | null {
    const status = item.status || {};
    const spec = item.spec || {};
    if (item.metadata?.deletionTimestamp) return null;
    if (kind === 'Job') {
        const failure = status.conditions?.find((c: any) => c.type === 'Failed' && c.status === 'True');
        return failure ? failure.reason || 'Failed' : null;
    }
    if (kind === 'Pod') {
        if (status.phase === 'Succeeded') return null;
        const containers = [...(status.initContainerStatuses ?? []), ...(status.containerStatuses ?? [])];
        const failed = containers.find(c => c.state?.waiting?.reason && !['PodInitializing', 'ContainerCreating'].includes(c.state.waiting.reason));
        if (failed) return failed.state.waiting.reason;
        if (status.phase === 'Failed') return status.reason || 'Failed';
        if (status.phase === 'Pending') return 'Pending';
        return ready(item) === false ? 'Not ready' : null;
    }
    const desired = kind === 'DaemonSet' ? status.desiredNumberScheduled : spec.replicas ?? 1;
    const count = kind === 'DaemonSet' ? status.numberReady : kind === 'Deployment' ? status.availableReplicas : status.readyReplicas;
    if (desired == null || !item.status) return 'Status unknown';
    return (count ?? 0) < desired ? `${count ?? 0} / ${desired} ${kind === 'Deployment' ? 'available' : 'ready'}` : null;
}
