export type FieldChange = { path: string; before: unknown; after: unknown };
type Fields = Record<string, unknown>;

function fields(value: unknown): value is Fields {
    return value != null && typeof value === 'object';
}

// Use element names for Kubernetes lists when both sides have unique names.
// Indexing every container by its position makes a simple insertion look like
// every existing container was replaced.
function byName(items: unknown[]) {
    if (!items.every(i => fields(i) && typeof i.name === 'string' && i.name)) return null;
    const pairs = (items as Fields[]).map(i => [String(i.name), i]);
    return new Set(pairs.map(p => p[0])).size === pairs.length ? Object.fromEntries(pairs) : null;
}

export function fieldChanges(before: unknown, after: unknown): FieldChange[] {
    const result: FieldChange[] = [];
    function compare(a: unknown, b: unknown, path: string, depth: number) {
        if (Object.is(a, b)) return;
        if (depth < 32 && fields(a) && fields(b) && Array.isArray(a) === Array.isArray(b)) {
            let left: Fields = a, right: Fields = b;
            if (Array.isArray(a) && Array.isArray(b)) {
                const old = byName(a), next = byName(b);
                if (old && next) {
                    left = old;
                    right = next;
                    if (a.length === b.length && Object.keys(old).every(k => Object.prototype.hasOwnProperty.call(next, k)) &&
                        a.some((v, i) => v.name !== b[i].name)) {
                        result.push({ path: path + ' (order)', before: a.map(v => v.name), after: b.map(v => v.name) });
                    }
                }
            }
            for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
                const get = (value: Fields) => Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
                const child = path ? (/^[a-zA-Z_][\w-]*$/.test(key) ? '.' + key : '[' + JSON.stringify(key) + ']') : key;
                compare(get(left), get(right), path + child, depth + 1);
            }
            return;
        }
        result.push({ path: path || 'Value', before: a, after: b });
    }
    compare(before, after, '', 0);
    return result;
}
