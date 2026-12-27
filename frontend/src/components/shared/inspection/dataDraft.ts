import yaml from 'js-yaml';

export type DataKind = 'ConfigMap' | 'Secret';
export type DataKey = {
    id: number; key: string; value: string; encoding: 'text' | 'base64'; source: 'data' | 'binaryData';
};
export type DataDraft = { document: any; keys: DataKey[] };

const masked = '<unchanged · masked>';

export function encodeText(text: string) {
    const bytes = new TextEncoder().encode(text);
    let raw = '';
    for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(raw);
}

export function decodeText(value: string) {
    const raw = atob(value);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
}

export function storedValue(kind: DataKind, key: DataKey) {
    if (key.encoding === 'base64') {
        const encoded = key.value.replace(/\s/g, '');
        try {
            if (btoa(atob(encoded)) === encoded) return encoded;
        } catch { /* report the key, never the value */ }
        throw Error(`Enter valid Base64 for ${key.key}.`);
    }
    return kind === 'Secret' || key.source === 'binaryData' ? encodeText(key.value) : key.value;
}

export function parseObject(text: string, kind: DataKind, namespace: string, name: string, uid?: string, revision?: string) {
    let doc;
    try { doc = yaml.load(text, { schema: yaml.JSON_SCHEMA }); }
    catch { throw Error('Check YAML syntax and duplicate fields.'); }
    const m = doc?.metadata;
    if (!m?.uid || !m.resourceVersion || (doc.kind && doc.kind !== kind) || (doc.apiVersion && doc.apiVersion !== 'v1') ||
        m.namespace !== namespace || m.name !== name || (uid && m.uid !== uid) || (revision && revision !== m.resourceVersion)) {
        throw Error('Object identity or revision changed. Open the original object again.');
    }
    if (doc.stringData !== undefined || (kind === 'Secret' && doc.binaryData !== undefined)) {
        throw Error('Edit Secret values from the Keys tab.');
    }
    return doc;
}

export function readDraft(kind: DataKind, input: any): DataDraft {
    const { data, binaryData, ...document } = input;
    const keys: DataKey[] = [];
    for (const source of ['data', 'binaryData'] as const) {
        const values = input[source] ?? {};
        if (Array.isArray(values) || typeof values !== 'object') throw Error(`Check the ${source} mapping.`);
        for (const [key, value] of Object.entries(values)) {
            if (typeof value !== 'string') throw Error(`Quote the value of ${key} as a string.`);
            const row: DataKey = { id: keys.length, source, key, value, encoding: 'text' };
            if (kind === 'Secret') {
                try { row.value = decodeText(value); }
                catch { row.encoding = 'base64'; }
            } else if (source === 'binaryData') row.encoding = 'base64';
            keys.push(row);
        }
    }
    return { document, keys };
}

export function writeDraft(kind: DataKind, draft: DataDraft) {
    const seen = new Set<string>();
    const doc = { ...draft.document };
    for (const { key } of draft.keys) {
        if (!/^[a-zA-Z0-9._-]{1,253}$/.test(key) || key === '.' || key.startsWith('..')) throw Error('Enter a valid Kubernetes data key.');
        if (seen.has(key)) throw Error(`Duplicate key ${key}.`);
        seen.add(key);
    }
    for (const source of ['data', 'binaryData'] as const) {
        const entries = draft.keys.filter(k => k.source === source).map(k => [k.key, storedValue(kind, k)]);
        if (entries.length) doc[source] = Object.fromEntries(entries);
    }
    return doc;
}

// A Secret's annotations can include the entire last applied manifest.
// Never put them or the original payload in the YAML editor or undo stack.
export function draftYaml(kind: DataKind, draft: DataDraft) {
    const doc = writeDraft(kind, draft);
    if (kind === 'Secret') {
        doc.metadata = { ...doc.metadata };
        if (doc.metadata.annotations) doc.metadata.annotations = masked;
        if (doc.data) doc.data = Object.fromEntries(draft.keys.map(k => [k.key, masked]));
    }
    return yaml.dump(doc, { lineWidth: -1, noRefs: true, noCompatMode: false });
}

export function fromDraftYaml(kind: DataKind, text: string, draft: DataDraft) {
    const m = draft.document.metadata;
    const doc = parseObject(text, kind, m.namespace, m.name, m.uid, m.resourceVersion);
    if (kind === 'Secret') {
        if ((doc.metadata.annotations !== masked && m.annotations) || (!m.annotations && doc.metadata.annotations !== undefined)) {
            throw Error('Keep the protected annotation marker unchanged.');
        }
        if (m.annotations) doc.metadata.annotations = m.annotations;
        if (Object.keys(doc.data ?? {}).length !== draft.keys.length || draft.keys.some(k => doc.data?.[k.key] !== masked)) {
            throw Error('Keep masked data unchanged here. Add, rename or replace values in Keys.');
        }
        const { data, ...document } = doc;
        return { document, keys: draft.keys };
    }
    const parsed = readDraft(kind, doc);
    writeDraft(kind, parsed);
    return parsed;
}

export function downloadEntry(key: DataKey) {
    const binary = key.encoding === 'base64';
    return { key: key.key, value: binary ? '' : key.value, source: key.source,
        base64Value: binary ? storedValue('Secret', key) : encodeText(key.value), encoding: key.encoding, isBinary: binary };
}
