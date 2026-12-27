export type Mount = { name: string; path: string; source: string; readOnly: boolean; sensitive: boolean };
export type ContainerStorage = { rootReadOnly: boolean; mounts: Mount[] };

export function fileStorage(pod: any): Record<string, ContainerStorage> {
    const spec = pod.spec ?? {};
    const volumes = spec.volumes ?? [];
    return Object.fromEntries([...(spec.initContainers ?? []), ...(spec.containers ?? [])].map(c => {
        const mounts = (c.volumeMounts ?? []).map((m: any): Mount => {
            const v = volumes.find((volume: any) => volume.name === m.name) ?? {};
            const sensitive = !!(v.secret || v.projected);
            return { name: m.name, path: String(m.mountPath).replace(/\/+$/, '') || '/',
                source: v.persistentVolumeClaim?.claimName || Object.keys(v).find(key => key !== 'name') || 'volume',
                readOnly: !!(m.readOnly || v.configMap || v.downwardAPI || v.persistentVolumeClaim?.readOnly || sensitive), sensitive };
        });
        return [c.name, { rootReadOnly: !!c.securityContext?.readOnlyRootFilesystem, mounts }];
    }));
}

export function mountAt(storage: ContainerStorage | undefined, path: string) {
    return storage?.mounts.filter(m => m.path === '/' || m.path === path || path.startsWith(m.path + '/'))
        .sort((a,b) => b.path.length - a.path.length)[0];
}

export function canChangePath(storage: ContainerStorage | undefined, path: string) {
    if (path === '/' || storage?.mounts.some(m => m.path === path || m.path.startsWith(path + '/'))) return false;
    return !(mountAt(storage, path)?.readOnly ?? storage?.rootReadOnly);
}

export function transferFiles(paths: string[], existing: string[]) {
    const seen = new Set<string>();
    return paths.map(local => {
        const name = local.split(/[\\/]/).pop() ?? '';
        const conflict = existing.includes(name);
        const duplicate = seen.has(name);
        seen.add(name);
        return { name, local, conflict, duplicate };
    });
}
