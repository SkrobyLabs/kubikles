// Storage can be unserved after a conversion or version migration.
export function preferredServedVersion(versions: { name?: string; served?: boolean; storage?: boolean; deprecated?: boolean }[] = []) {
    const available = versions.filter(v => v.served && v.name);
    return (available.find(v => v.storage && !v.deprecated) || available.find(v => !v.deprecated) || available[0])?.name;
}
