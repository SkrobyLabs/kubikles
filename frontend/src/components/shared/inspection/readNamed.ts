import yaml from 'js-yaml';
import { getResourceByKind } from '~/utils/resourceRegistry';

export type Reference = { kind: string; name: string; namespace?: string; uid?: string };

// Fetch a single named relation through the same scoped API as the YAML
// editor. Guard against a same-name replacement when the reference has a UID.
export async function readNamed({ kind, name, namespace, uid }: Reference) {
    const def = getResourceByKind(kind);
    if (!def || def.kind === 'Secret' || !name || (def.namespaced && !namespace)) {
        throw new Error('This reference needs the dedicated resource view.');
    }
    const text = await def.getYaml(namespace || '', name);
    const item = yaml.load(text, { schema: yaml.JSON_SCHEMA }) as any;
    if (item?.metadata?.name !== name || (item.kind && item.kind !== def.kind) ||
        (def.namespaced && item.metadata.namespace !== namespace)) {
        throw new Error('The returned object does not match this reference.');
    }
    if (uid && item.metadata.uid !== uid) throw new Error('This name now belongs to another object.');
    return item;
}
