import yaml from 'js-yaml';
import { fieldChanges } from '~/components/shared/inspection/changes';

export const sensitive = (path: string) => /password|passwd|secret|token|private[-_.]?key|api[-_.]?key|credential|authorization|certificate|\.dockerconfigjson/i.test(path);
const hidden = '•••• masked ••••';

// Construct fresh display objects. Even annotations can include a previous
// Secret (last-applied-configuration), so allow only its public identity.
function displayValue(value: any, depth = 0, budget = { left: 80000 }): any {
    if (depth > 48 || --budget.left < 0) throw new Error('Document too complex');
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(v => displayValue(v, depth + 1, budget));
    if (String(value.kind).toLowerCase() === 'secret') return {
        apiVersion: value.apiVersion,
        kind: 'Secret',
        metadata: { name: value.metadata?.name, namespace: value.metadata?.namespace },
        data: hidden,
    };
    return Object.fromEntries(Object.entries(value).map(([key, v]) => {
        const mask = sensitive(key) || key === 'kubectl.kubernetes.io/last-applied-configuration' ||
            (key === 'value' && sensitive(String(value.name)));
        return [key, mask && typeof v !== 'boolean' ? hidden : displayValue(v, depth + 1, budget)];
    }));
}

export function maskedValues(value: unknown) {
    try { return displayValue(value); } catch { return { unavailable: 'Cannot safely render these values' }; }
}

export function maskedNotes(text: string) {
    if (/kind\s*:\s*['"]?Secret\b|-----BEGIN [^\n]*PRIVATE KEY/.test(text)) return 'Notes containing sensitive material are hidden.';
    return text.split('\n').map(line => sensitive(line) ? hidden : line).join('\n');
}

type Rendered = { key: string; label: string; hook?: string; value: any; secret: boolean };
export type RenderedSet = { items: Map<string, Rendered>; issues: string[]; text: string };

export function rendering(raw: string, namespace: string): RenderedSet {
    const items = new Map<string, Rendered>();
    const issues: string[] = [];
    let text = '';
    const add = (doc: any, depth = 0) => {
        if (doc == null) return;
        if (depth > 10 || items.size > 10000) throw new Error();
        if (typeof doc.kind === 'string' && /List$/.test(doc.kind) && Array.isArray(doc.items)) {
            for (const item of doc.items) add(item, depth + 1);
            return;
        }
        if (typeof doc.kind !== 'string' || typeof doc.metadata?.name !== 'string') {
            issues.push('An unnamed or unrecognized document was omitted.');
            return;
        }
        const metadata = doc.metadata;
        const hook = metadata.annotations?.['helm.sh/hook'];
        const group = String(doc.apiVersion || '').includes('/') ? doc.apiVersion.split('/')[0] : '';
        const global = /^(ClusterRole(Binding)?|Namespace|PersistentVolume|StorageClass|CustomResourceDefinition|CSIDriver|(?:Mutating|Validating)WebhookConfiguration|PriorityClass|APIService|IngressClass|RuntimeClass)$/.test(doc.kind);
        const ns = global ? '' : String(metadata.namespace || namespace);
        const key = JSON.stringify([group, doc.kind, ns, metadata.name, !!hook]);
        if (items.has(key)) {
            issues.push('A duplicate resource identity was omitted.');
            return;
        }
        const label = doc.kind + ' · ' + (ns ? ns + '/' : '') + metadata.name;
        const secret = doc.kind.toLowerCase() === 'secret';
        items.set(key, { key, label, value: displayValue(doc), secret,
            hook: typeof hook === 'string' ? (secret ? 'Hook' : hook) : undefined });
    };
    try {
        yaml.loadAll(raw || '', (doc: any) => add(doc), { schema: yaml.JSON_SCHEMA });
        text = [...items.values()].map(item => yaml.dump(item.value, { noRefs: true, lineWidth: -1 })).join('---\n');
    } catch {
        // YAML errors include source snippets. Do not echo those to the UI.
        issues.push('A document could not be parsed safely. The comparison is incomplete.');
    }
    return { items, issues, text };
}

export function reviewChanges(current: RenderedSet | undefined, proposed: RenderedSet) {
    const groups: Record<string, { before?: Rendered; after?: Rendered }[]> = {};
    for (const key of new Set([...current?.items.keys() || [], ...proposed.items.keys()])) {
        const before = current?.items.get(key);
        const after = proposed.items.get(key);
        let group: string;
        if (before?.hook || after?.hook) group = 'Hooks';
        else if (!current) group = 'Rendered';
        else if (!after) group = proposed.issues.length ? 'Unverified' : 'Removals';
        else if (!before) group = current.issues.length ? 'Unverified' : 'Creates';
        else if (after.secret) group = 'Masked Secrets';
        else if (fieldChanges(before.value, after.value).length) group = 'Updates';
        else group = 'No visible change';
        (groups[group] ??= []).push({ before, after });
    }
    return groups;
}
