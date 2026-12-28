// A released PV can outlive a deleted claim. Resolve by UID before linking.
export function claimIdentity(volume: any, claim: any) {
    const ref = volume.spec?.claimRef;
    if (!ref?.uid || !claim?.metadata?.uid) return 'unknown';
    return ref.uid === claim.metadata.uid && ref.name === claim.metadata.name && ref.namespace === claim.metadata.namespace
        ? 'match' : 'replaced';
}

export function consumersByClaim(pods: any[]) {
    const result = new Map<string, { pod: any; mounts: string[] }[]>();
    for (const pod of pods) {
        const spec = pod.spec || {};
        const containers = [...(spec.initContainers || []), ...(spec.containers || []), ...(spec.ephemeralContainers || [])];
        const claims = new Map<string, Set<string>>();
        for (const volume of spec.volumes || []) {
            const claim = volume.persistentVolumeClaim?.claimName;
            if (!claim) continue;
            const key = pod.metadata?.namespace + '/' + claim;
            const paths = claims.get(key) || new Set<string>();
            claims.set(key, paths);
            for (const container of containers) {
                for (const mount of [...(container.volumeMounts || []), ...(container.volumeDevices || [])]) {
                    if (mount.name === volume.name) {
                        paths.add(container.name + ' · ' + (mount.mountPath || mount.devicePath || '—'));
                    }
                }
            }
        }
        for (const [key, paths] of claims) {
            const values = result.get(key) || [];
            values.push({ pod, mounts: [...paths] });
            result.set(key, values);
        }
    }
    return result;
}

export function classSettings(sc: any) {
    return {
        provisioner: sc.provisioner,
        reclaimPolicy: sc.reclaimPolicy || 'Delete',
        volumeBindingMode: sc.volumeBindingMode || 'Immediate',
        allowVolumeExpansion: sc.allowVolumeExpansion ?? false,
        parameters: sc.parameters || {},
        mountOptions: sc.mountOptions || [],
        allowedTopologies: sc.allowedTopologies || [],
    };
}

export function registrationGrid(nodes: any[] | undefined, registrations: any[], declared: string[]) {
    const drivers = new Set(declared);
    type MatrixRow = { name: string; node?: any; registration?: any; drivers: Map<string, any> };
    const rows = new Map<string, MatrixRow>();
    for (const node of nodes || []) {
        rows.set(node.metadata.name, { name: node.metadata.name, node, drivers: new Map() });
    }
    for (const item of registrations) {
        const name = item.metadata.name;
        const row: MatrixRow = rows.get(name) || { name, drivers: new Map() };
        row.registration = item;
        for (const driver of item.spec?.drivers || []) {
            drivers.add(driver.name);
            row.drivers.set(driver.name, driver);
        }
        rows.set(name, row);
    }
    return {
        rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)),
        drivers: [...drivers].sort(),
    };
}

export function lifecycleMode(driver: any, mode: string) {
    const supported = driver?.spec?.volumeLifecycleModes;
    if (!Array.isArray(supported) || supported.length === 0) return 'Undeclared';
    return supported.includes(mode) ? 'Supported' : 'Unsupported';
}
