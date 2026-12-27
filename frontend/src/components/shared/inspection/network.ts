export const serviceName = (slice: any) => slice.metadata?.labels?.['kubernetes.io/service-name'];

export function slicesFor(slices: any[], service: any) {
    const { name, namespace, uid } = service.metadata;
    return slices.filter(s => {
        if (s.metadata?.namespace !== namespace || serviceName(s) !== name) return false;
        const owner = s.metadata.ownerReferences?.find((r: any) => r.kind === 'Service');
        return !uid || !owner?.uid || uid === owner.uid;
    });
}

export function endpointGroups(slices: any[]) {
    const groups = new Map<string, { label: string; rows: { slice: any; endpoint?: any; index: number }[] }>();
    for (const slice of slices) {
        const endpoints: any[] = slice.endpoints?.length ? slice.endpoints : [undefined];
        endpoints.forEach((endpoint, index) => {
            const label = [slice.metadata.namespace + '/' + (serviceName(slice) || 'Unassigned'), slice.addressType || 'Unknown family',
                endpoint?.zone || 'Zone unknown'].join(' · ');
            if (!groups.has(label)) groups.set(label, { label, rows: [] });
            groups.get(label)!.rows.push({ slice, endpoint, index });
        });
    }
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function endpointsByPort(slices: any[], port: any) {
    const candidates = slices.filter(s => s.ports?.some((p: any) =>
        (p.name || '') === (port.name || '') && (p.protocol || 'TCP') === (port.protocol || 'TCP')));
    const endpoints = candidates.flatMap(s => s.endpoints || []);
    return {
        endpoints, ready: endpoints.filter(e => e.conditions?.ready === true).length,
        unknown: endpoints.filter(e => e.conditions?.ready == null).length,
    };
}

export type Route = {
    ingress: any; host: string; path: string; match: string; service?: string; port?: string | number;
    resource?: { apiGroup: string; kind: string; name: string }; field: string;
};

export function ingressRoutes(ingress: any): Route[] {
    const routes: Route[] = [];
    const add = (host: string, path: string, match: string, backend: any, field: string) => routes.push({
        ingress, host, path, match, service: backend?.service?.name ?? backend?.serviceName,
        port: backend?.service?.port?.number ?? backend?.service?.port?.name ?? backend?.servicePort,
        field, resource: backend?.resource,
    });
    ingress.spec?.rules?.forEach((rule: any, i: number) => {
        rule.http?.paths?.forEach((p: any, j: number) => add(rule.host || '*', p.path || '/', p.pathType || 'Controller',
            p.backend, `spec.rules[${i}].http.paths[${j}].backend`));
    });
    const fallback = ingress.spec?.defaultBackend ?? ingress.spec?.backend;
    if (fallback) add('Default backend', '*', 'Fallback', fallback, ingress.spec.defaultBackend ? 'spec.defaultBackend' : 'spec.backend');
    return routes;
}

export function routePort(service: any, route: Route) {
    return service.spec?.ports?.find((p: any) => typeof route.port === 'number' ? p.port === route.port : p.name === route.port);
}

export type RoutePart = { item?: any; name?: string; field?: string; note?: string };
export type RouteBranch = Record<'Ingress' | 'Service' | 'EndpointSlice' | 'Pod' | 'Node', RoutePart>;

export function traceBranches(kind: string, name: string, namespace: string,
    inventory: Record<string, any[] | undefined>, denied: Set<string>) {
    const services = new Map(inventory.Service?.map(s => [s.metadata.name, s]));
    const pods = new Map(inventory.Pod?.map(s => [s.metadata.name, s]));
    const nodes = new Map(inventory.Node?.map(s => [s.metadata.name, s]));
    const slices = inventory.EndpointSlice ?? [];
    const routes = (inventory.Ingress ?? []).flatMap(ingressRoutes);
    const missing = (type: string, label: string) => denied.has(type) ? 'Access denied' : inventory[type] ? label : 'Unavailable';
    const fromPod = (target: any, index: number) => {
        const field = `endpoints[${index}].targetRef`;
        const ref = target?.targetRef;
        const candidate = ref?.kind === 'Pod' && (!ref.namespace || ref.namespace === namespace) ? pods.get(ref.name) : undefined;
        const replaced = candidate && ref.uid && candidate.metadata.uid !== ref.uid;
        const item = replaced ? undefined : candidate;
        const node = item?.spec?.nodeName || target?.nodeName;
        const pod: RoutePart = {
            name: ref?.name, item, field, note: !target ? undefined : !ref ? 'No target reference' : ref.kind !== 'Pod' ? ref.kind :
                replaced ? 'UID changed' : !item ? missing('Pod', 'Pod not found') : undefined,
        };
        const host: RoutePart = { name: node, item: nodes.get(node), field: item?.spec?.nodeName ? 'spec.nodeName' : `endpoints[${index}].nodeName`,
            note: node && !nodes.has(node) ? missing('Node', 'Node not found') : !node && item ? 'Unscheduled' : undefined };
        return { Pod: pod, Node: host };
    };

    const branches: RouteBranch[] = [];
    const origins = new Set<string>();
    if (kind === 'ingress') {
        for (const route of routes) if (route.ingress.metadata.name === name && route.service) origins.add(route.service);
    } else if (kind === 'pod' || kind === 'endpointslice') {
        for (const slice of slices) {
            if (kind === 'pod' ? slice.endpoints?.some((ep: any) => ep.targetRef?.kind === 'Pod' && ep.targetRef.name === name) :
                slice.metadata.name === name) origins.add(serviceName(slice) || '');
        }
        if (kind === 'pod') for (const svc of inventory.Service || []) {
            const labels = pods.get(name)?.metadata?.labels;
            const selector = Object.entries(svc.spec?.selector || {});
            if (labels && selector.length && selector.every(([k, v]) => labels[k] === v)) origins.add(svc.metadata.name);
        }
    } else origins.add(name);

    for (const origin of origins) {
        const svc = services.get(origin);
        const links = routes.filter(r => r.service === origin && (kind !== 'ingress' || r.ingress.metadata.name === name));
        const associated = svc ? slicesFor(slices, svc) : slices.filter(s => (serviceName(s) || '') === origin);
        for (const route of links.length ? links : [undefined]) {
            const Ingress: RoutePart = route ? { item: route.ingress, field: route.field,
                note: route.host + route.path + ' → ' + (route.port ?? '—') } : { note: missing('Ingress', 'No HTTP route') };
            const port = route && svc ? routePort(svc, route) : null;
            const Service: RoutePart = { item: svc, name: origin,
                field: port ? `spec.ports[${svc.spec.ports.indexOf(port)}]` : 'metadata.name',
                note: !origin ? 'No service label' : !svc ? missing('Service', 'Service not found') :
                    route && !port ? 'Port missing' : port ? 'Target · ' + (port.targetPort || port.port) : undefined };
            for (const s of associated.length ? associated : [undefined]) {
                const eps = s?.endpoints?.length ? s.endpoints : [undefined];
                eps.forEach((ep: any, i: number) => {
                    const EndpointSlice: RoutePart = { item: s, field: 'metadata.labels[kubernetes.io/service-name]',
                        note: !s ? missing('EndpointSlice', 'No matching slices') : !ep ? 'Empty slice' :
                            ep.addresses?.join(', ') + ' · ' + (ep.conditions?.ready == null ? 'Unknown' : ep.conditions.ready ? 'Ready' : 'Not ready') };
                    branches.push({ Ingress, Service, EndpointSlice, ...fromPod(ep, i) });
                });
            }
        }
    }
    if (kind === 'ingress') for (const r of routes.filter(r => r.ingress.metadata.name === name && !r.service)) {
        branches.push({ Ingress: { item: r.ingress, field: r.field, note: r.host + r.path },
            Service: { note: r.resource ? 'Resource · ' + r.resource.kind + '/' + r.resource.name : 'No backend' }, EndpointSlice: {}, Pod: {}, Node: {} });
    }
    if (kind === 'pod' && !branches.some(b => b.Pod.name === name)) {
        const pod = pods.get(name);
        const node = pod?.spec?.nodeName;
        branches.unshift({ Ingress: {}, Service: {}, EndpointSlice: { note: missing('EndpointSlice', 'No target reference') },
            Pod: { item: pod, name, note: pod ? undefined : missing('Pod', 'Pod not found') },
            Node: { name: node, item: nodes.get(node), field: 'spec.nodeName', note: node && !nodes.has(node) ? missing('Node', 'Node not found') : undefined } });
    }
    return branches;
}
