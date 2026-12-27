import type { DataKind } from './dataDraft';

export type Consumer = {
    kind: string; item: any; path: string; delivery: string; key?: string;
    optional?: boolean; hosts?: string[];
};

export function consumers(kind: string, item: any, type: DataKind, namespace: string, name: string) {
    const refs: Consumer[] = [];
    if (!namespace || !name || item.metadata?.namespace !== namespace) return refs;
    function add(match: string, path: string, delivery: string, extra: Partial<Consumer> = {}) {
        if (match === name) refs.push({ kind, item, path, delivery, ...extra });
    }
    const secret = type === 'Secret';
    if (kind === 'Ingress') {
        if (secret) item.spec?.tls?.forEach((t: any, i: number) =>
            add(t.secretName, `spec.tls[${i}].secretName`, 'TLS', { hosts: t.hosts ?? [] }));
        return refs;
    }
    if (kind === 'ServiceAccount') {
        if (secret) for (const key of ['secrets', 'imagePullSecrets']) {
            item[key]?.forEach((ref: any, i: number) => add(ref.name, `${key}[${i}].name`, key === 'secrets' ? 'Account' : 'Image pull'));
        }
        return refs;
    }
    const base = kind === 'Pod' ? 'spec' : kind === 'CronJob' ? 'spec.jobTemplate.spec.template.spec' : 'spec.template.spec';
    const spec = base.split('.').reduce((obj, key) => obj?.[key], item);
    if (!spec) return refs;
    if (secret) spec.imagePullSecrets?.forEach((r: any, i: number) => add(r.name, `${base}.imagePullSecrets[${i}].name`, 'Image pull'));
    const source = secret ? 'secret' : 'configMap';
    spec.volumes?.forEach((v: any, i: number) => {
        const path = `${base}.volumes[${i}]`;
        const mounts = ['containers', 'initContainers', 'ephemeralContainers'].flatMap(group =>
            (spec[group] ?? []).flatMap((c: any) => (c.volumeMounts ?? []).filter((m: any) => m.name === v.name)
                .map((m: any) => c.name + ' → ' + m.mountPath + (m.subPath || m.subPathExpr ? ' (subPath)' : ''))));
        const volume = (src: any, prefix: string, field: string) => {
            if (!src) return;
            const label = 'Volume · ' + (mounts.join(', ') || v.name);
            if (src.items?.length) src.items.forEach((it: any, j: number) =>
                add(src[field], `${prefix}.items[${j}].key`, label + ' · ' + it.path, { key: it.key, optional: src.optional }));
            else add(src[field], prefix + '.' + field, label, { optional: src.optional });
        };
        volume(v[source], path + '.' + source, secret ? 'secretName' : 'name');
        v.projected?.sources?.forEach((s: any, j: number) =>
            volume(s[source], `${path}.projected.sources[${j}].${source}`, 'name'));
        if (secret && v.csi?.nodePublishSecretRef) add(v.csi.nodePublishSecretRef.name, path + '.csi.nodePublishSecretRef.name', 'CSI');
    });
    for (const group of ['containers', 'initContainers', 'ephemeralContainers']) spec[group]?.forEach((c: any, i: number) => {
        const basePath = `${base}.${group}[${i}]`;
        c.env?.forEach((env: any, j: number) => {
            const ref = env.valueFrom?.[source + 'KeyRef'];
            if (ref) add(ref.name, `${basePath}.env[${j}].valueFrom.${source}KeyRef.key`,
                `Environment · ${c.name} → ${env.name}`, { key: ref.key, optional: ref.optional });
        });
        c.envFrom?.forEach((env: any, j: number) => {
            const ref = env[source + 'Ref'];
            if (ref) add(ref.name, `${basePath}.envFrom[${j}].${source}Ref.name`,
                `Environment · ${c.name} → ${env.prefix ?? ''}*`, { optional: ref.optional });
        });
    });
    return refs;
}
