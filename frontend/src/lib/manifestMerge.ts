import { inspectManifest, type Issue } from './manifest';

type Fields = Record<string, unknown>;
function map(value: unknown): value is Fields {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function child(obj: unknown, key: string) {
    return map(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}
function same(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v,i) => same(v, b[i]));
    if (!map(a) || !map(b)) return false;
    return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => same(a[k],child(b,k)));
}

// Kubernetes returns some typed resources without TypeMeta. Preserve the exact
// fields that were loaded, including an absent apiVersion or kind.
export function revision(source: string) {
    const inspected = inspectManifest(source, 'update');
    const { doc, issues } = inspected;
    let value: Fields = {};
    if (inspected.editable) {
        try {
            value = doc.toJS({ maxAliasCount: 50 });
        } catch {
            issues.push({ message: 'Cannot resolve YAML references. Check anchors and aliases.' });
        }
    }
    const uid = String(doc.getIn(['metadata','uid']) ?? '');
    const version = String(doc.getIn(['metadata','resourceVersion']) ?? '');
    if (!issues.length && (!inspected.name || !uid || !version)) {
        issues.push({ message: 'Keep the original name, UID and resource version.', field: 'metadata' });
    }
    return { ...inspected, source, value, version, uid };
}

type Revision = ReturnType<typeof revision>;
export type Resolution = 'draft' | 'live';
export type RevisionChange = {
    path: string[]; field: string; original: unknown; draft: unknown; live: unknown;
    local: boolean; remote: boolean; conflict: boolean;
};
const fixed = ['apiVersion','kind','metadata.name','metadata.namespace','metadata.uid','metadata.resourceVersion'];

export function reviewRevisions(base: Revision, edit: Revision, current: Revision) {
    const issues: Issue[] = [...edit.issues];
    const changes: RevisionChange[] = [];
    if (base.issues.length || current.issues.length) issues.push({message: 'The server did not return a complete resource. Refresh before saving.'});
    if (!issues.length) for (const field of fixed) {
        const path = field.split('.');
        if (base.doc.getIn(path) !== edit.doc.getIn(path)) issues.push({ field, message: 'This field identifies the original revision. Restore its value.' });
    }
    const replaced = fixed.slice(0,-1).some(field => {
        const path = field.split('.');
        return base.doc.getIn(path) !== current.doc.getIn(path);
    });
    function visit(original: unknown, draft: unknown, live: unknown, path: string[]) {
        // Treat a changed list as a unit. Positional merging can apply an edit
        // to the wrong container after a concurrent insertion or reorder.
        if ((map(original) || original === undefined) && map(draft) && map(live) && path.length < 48 &&
            (original !== undefined || (Object.keys(draft).length && Object.keys(live).length))) {
            const keys = new Set([...Object.keys(original ?? {}), ...Object.keys(draft), ...Object.keys(live)]);
            for (const key of keys) visit(child(original,key), child(draft,key), child(live,key), [...path,key]);
            return;
        }
        const local = !same(original,draft), remote = !same(original,live);
        if (!local && !remote) return;
        const field = path.map((part,i) => !i ? part : /^[\w-]+$/.test(part) ? '.' + part : '[' + JSON.stringify(part) + ']').join('');
        if (field === 'metadata.resourceVersion') return;
        changes.push({ path, field, original, draft, live, local, remote, conflict: local && remote && !same(draft,live) });
    }
    if (!issues.length && !replaced) visit(base.value,edit.value,current.value,[]);
    const conflicts = changes.filter(c => c.conflict);
    const newer = replaced || base.version !== current.version || changes.some(c => c.remote);
    function merge(choices: Record<string, Resolution>) {
        if (replaced || issues.length || conflicts.some(c => !['draft','live'].includes(choices[c.field]))) throw new Error('Review all conflicts before merging.');
        const output = edit.doc.clone();
        for (const row of changes) {
            if (!row.remote || (row.local && choices[row.field] !== 'live')) continue;
            if (row.live === undefined) output.deleteIn(row.path);
            else output.setIn(row.path, current.doc.getIn(row.path, true));
        }
        output.setIn(['metadata','resourceVersion'], current.doc.getIn(['metadata','resourceVersion'], true));
        return output.toString({lineWidth: 0});
    }
    return { issues, changes, conflicts, newer, replaced, merge };
}

export function serverIssue(error: string): Issue {
    const field = error.match(/(?:^|\s)([A-Za-z][\w.-]*(?:\[\d+\][\w.-]*)*):\s*(?:Invalid|Required|Forbidden|Unsupported|Duplicate|Too|Not found)/i)?.[1];
    const line = error.match(/\bline (\d+)\b/i)?.[1];
    return { message: error, field, line: line ? Number(line) : undefined };
}
