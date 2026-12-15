const storageKey = 'kubikles_sidebar_favourites';

export function readFavourites(): string[] {
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
        return Array.isArray(saved) ? [...new Set(saved.filter(key => typeof key === 'string'))] : [];
    } catch {
        return [];
    }
}

export function saveFavourites(keys: string[]) {
    try {
        localStorage.setItem(storageKey, JSON.stringify(keys));
    } catch {
        // Keep favourites available for this session when storage is disabled.
    }
}

export function toggleFavourite(keys: string[], key: string) {
    return keys.includes(key) ? keys.filter(value => value !== key) : [...keys, key];
}

// A CRD's group and plural identify it across clusters and storage versions.
export function customResourceItem(res: {
    group: string;
    version: string;
    plural: string;
    kind: string;
    namespaced: boolean;
}) {
    return {
        id: `cr:${res.group}:${res.version}:${res.plural}:${res.kind}:${res.namespaced}`,
        favouriteKey: `cr:${res.group}:${res.plural}`,
        label: res.kind,
    };
}
