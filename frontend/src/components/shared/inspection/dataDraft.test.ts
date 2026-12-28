import { describe, expect, it } from 'vitest';
import { decodeText, draftYaml, encodeText, fromDraftYaml, parseObject, readDraft, writeDraft } from './dataDraft';
import { consumers } from './consumers';

const metadata = { name: 'item', namespace: 'team', resourceVersion: '3', uid: 'old' };
const config = { metadata, data: { text: 'no', utf8: 'โค้ด', another: '2000-02-07' }, binaryData: { image: '/w==' } };

describe('data editor', () => {
    it('keeps storage type, bytes, strings and object identity through YAML and key editing', () => {
        const draft = readDraft('ConfigMap', config);
        const source = draftYaml('ConfigMap', draft);
        expect(writeDraft('ConfigMap', fromDraftYaml('ConfigMap', source, draft))).toEqual(config);
        expect(() => parseObject(source, 'ConfigMap', 'team', 'item', 'new')).toThrow(/identity/);
        expect(() => parseObject(source, 'ConfigMap', 'team', 'item', 'old', '4')).toThrow(/revision/);
        draft.keys[0].key = 'image';
        expect(() => writeDraft('ConfigMap', draft)).toThrow(/Duplicate/);
    });

    it('never loads Secret values or annotations into the YAML buffer and preserves an untouched sibling', () => {
        const secret = {
            metadata: { ...metadata, annotations: { copy: 'synthetic-secret' } },
            data: { active: encodeText('synthetic-secret'), binary: '/w==' },
        };
        const draft = readDraft('Secret', secret);
        draft.keys[0].value = 'different';
        const source = draftYaml('Secret', draft);
        for (const value of ['different', encodeText('different'), 'synthetic-secret', '/w==']) expect(source).not.toContain(value);
        expect(writeDraft('Secret', fromDraftYaml('Secret', source, draft))).toEqual({
            ...secret, data: { active: encodeText('different'), binary: '/w==' },
        });
        expect(() => fromDraftYaml('Secret', source.replace('active', 'renamed'), draft)).toThrow(/unchanged/);
        draft.keys[1].value = 'invalid!';
        expect(() => writeDraft('Secret', draft)).toThrow(/Base64/);
    });

    it('preserves multibyte text, BOM and large values', () => {
        const text = '\uFEFF' + '日本語 👩‍💻'.repeat(16000);
        expect(decodeText(encodeText(text))).toBe(text);
    });
});

it('matches only the right namespace, type and exact mount and environment paths', () => {
    const spec = {
        initContainers: [{ name: 'bootstrap', envFrom: [{ configMapRef: { name: 'item' }, prefix: 'ENV_' }],
            volumeMounts: [{ name: 'settings', mountPath: '/app' }] }],
        volumes: [{ name: 'settings', projected: { sources: [{ configMap: { name: 'item', items: [{ key: 'cfg', path: 'local' }] } }] } }],
    };
    const cron = { metadata, spec: { jobTemplate: { spec: { template: { spec } } } } };
    const refs = consumers('CronJob', cron, 'ConfigMap', 'team', 'item');
    expect(refs.map(r => r.path)).toEqual([
        'spec.jobTemplate.spec.template.spec.volumes[0].projected.sources[0].configMap.items[0].key',
        'spec.jobTemplate.spec.template.spec.initContainers[0].envFrom[0].configMapRef.name',
    ]);
    expect(refs[0].delivery).toContain('/app');
    expect(refs[0].key).toBe('cfg');
    expect(consumers('CronJob', cron, 'Secret', 'team', 'item')).toEqual([]);
    expect(consumers('CronJob', cron, 'ConfigMap', 'elsewhere', 'item')).toEqual([]);
});
