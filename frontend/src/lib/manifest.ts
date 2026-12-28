import { isMap, isNode, LineCounter, parseDocument } from 'yaml';
import { BUILTIN_KINDS } from './links/kinds';

export type Issue = { field?: string; message: string; line?: number };
export function inspectManifest(source: string, mode: 'create' | 'update' = 'create') {
    const lines = new LineCounter();
    const doc = parseDocument(source, { lineCounter: lines, prettyErrors: false });
    const stringAt = (...path: string[]) => {
        const value = doc.getIn(path);
        return typeof value === 'string' ? value : '';
    };
    const kind = stringAt('kind');
    const apiVersion = stringAt('apiVersion');
    const name = stringAt('metadata', 'name');
    const prefix = stringAt('metadata', 'generateName');
    const namespace = stringAt('metadata', 'namespace');
    const scope = BUILTIN_KINDS.find(item => item.kind === kind)?.namespaced;
    const issues: Issue[] = doc.errors.map(error => ({ message: error.message, line: lines.linePos(error.pos[0]).line }));
    const syntaxValid = issues.length === 0 && isMap(doc.contents);
    if (!issues.length && !syntaxValid) issues.push({ message: 'Enter a single Kubernetes manifest.' });
    if (syntaxValid && mode === 'create') {
        if (!kind) issues.push({ field: 'kind', message: 'Specify a kind.' });
        if (!apiVersion) issues.push({ field: 'apiVersion', message: 'Specify an API version.' });
        if (!name && !prefix) issues.push({ field: 'metadata.name', message: 'Set name or generateName.' });
        if (scope === true && !namespace) issues.push({ field: 'metadata.namespace', message: 'Choose a namespace.' });
        if (scope === false && namespace) issues.push({ field: 'metadata.namespace', message: 'Remove the namespace for a cluster-scoped kind.' });
    }

    function setIdentity(field: 'name' | 'namespace', value: string) {
        // Update the document tree to retain comments, scalar styles and fields outside this form.
        const next = doc.clone();
        if (!isMap(next.get('metadata'))) next.set('metadata', next.createNode({}));
        if (value) next.setIn(['metadata', field], value);
        else next.deleteIn(['metadata', field]);
        return next.toString({ lineWidth: 0 });
    }

    function lineFor(field: string | string[]) {
        const path = Array.isArray(field) ? [...field] : field.replace(/\[(\d+)\]/g, '.$1').split('.');
        while (path.length) {
            const node = doc.getIn(path, true);
            if (isNode(node) && node.range) return lines.linePos(node.range[0]).line;
            path.pop();
        }
        return 1;
    }
    const editable = syntaxValid && (!doc.has('metadata') || isMap(doc.get('metadata')) || doc.get('metadata') == null);
    return { kind, apiVersion, name, prefix, namespace, scope, issues, editable, setIdentity, lineFor, doc };
}
