import { beforeEach, describe, expect, it, vi } from 'vitest';
// Node built-ins: this project ships no Node typings, so the imports are untyped here.
// @ts-expect-error untyped Node built-in
import { readFileSync } from 'fs';
// @ts-expect-error untyped Node built-in
import { join, dirname } from 'path';
// @ts-expect-error untyped Node built-in
import { fileURLToPath } from 'url';

const app = vi.hoisted(() => ({ DeleteObjectWithUID: vi.fn(async () => undefined) }));
vi.mock('wailsjs/go/main/App', () => app);

import { KIND_BY_RESOURCE_TYPE, deleteChecked, isReplacedError, selectedUid } from './checkedDelete';

beforeEach(() => app.DeleteObjectWithUID.mockClear());

describe('selectedUid', () => {
    it('accepts a real uid from a full object or an identity item', () => {
        expect(selectedUid({ metadata: { uid: 'abc-123', name: 'x' } })).toBe('abc-123');
    });
    it('rejects missing, empty and synthetic namespace/name keys', () => {
        expect(selectedUid({ metadata: { name: 'x' } })).toBe('');
        expect(selectedUid({ metadata: { uid: '' } })).toBe('');
        expect(selectedUid({ metadata: { uid: 'ns/x' } })).toBe('');
        expect(selectedUid(null)).toBe('');
    });
});

describe('isReplacedError', () => {
    it('recognizes the backend message as a string or an Error', () => {
        const msg = 'Pod web-0 was replaced since it was selected; nothing was deleted';
        expect(isReplacedError(msg)).toBe(true);
        expect(isReplacedError(new Error(msg))).toBe(true);
    });
    it('ignores other errors', () => {
        expect(isReplacedError('pods "web-0" not found')).toBe(false);
        expect(isReplacedError(undefined)).toBe(false);
    });
});

describe('deleteChecked', () => {
    it('sends kind, namespace, name and uid when the uid is known', async () => {
        const legacy = vi.fn(async () => undefined);
        await deleteChecked('statefulsets', 'ns', 'db', 'u1', legacy);
        expect(app.DeleteObjectWithUID).toHaveBeenCalledWith('StatefulSet', 'ns', 'db', 'u1');
        expect(legacy).not.toHaveBeenCalled();
    });
    it('falls back to the by-name call without a uid', async () => {
        const legacy = vi.fn(async () => undefined);
        await deleteChecked('statefulsets', 'ns', 'db', '', legacy);
        expect(legacy).toHaveBeenCalledOnce();
        expect(app.DeleteObjectWithUID).not.toHaveBeenCalled();
    });
    it('falls back for a resource type without a kind', async () => {
        const legacy = vi.fn(async () => undefined);
        await deleteChecked('helmreleases', 'ns', 'rel', 'u1', legacy);
        expect(legacy).toHaveBeenCalledOnce();
        expect(app.DeleteObjectWithUID).not.toHaveBeenCalled();
    });
    it('propagates the rejection', async () => {
        app.DeleteObjectWithUID.mockRejectedValueOnce('Pod x was replaced since it was selected; nothing was deleted');
        await expect(deleteChecked('pods', 'ns', 'x', 'u1', async () => undefined)).rejects.toMatch('replaced');
    });
});

describe('kind table parity with the Go deleters', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const go = readFileSync(join(here, '../../../pkg/k8s/delete_checked.go'), 'utf-8');
    const goKinds = new Set([...go.matchAll(/^\t"([A-Za-z]+)": func\(/gm)].map((m) => m[1]));

    it('finds the Go kinds', () => {
        expect(goKinds.size).toBeGreaterThan(30);
    });
    it('every mapped kind exists in the Go table', () => {
        for (const [type, kind] of Object.entries(KIND_BY_RESOURCE_TYPE)) {
            expect(goKinds.has(kind), `${type} -> ${kind}`).toBe(true);
        }
    });
    it('every Go kind is reachable from at least one resource type', () => {
        const mapped = new Set(Object.values(KIND_BY_RESOURCE_TYPE));
        for (const kind of goKinds) expect(mapped.has(kind), kind).toBe(true);
    });
});

describe('Wails binding arity of the identity-checked calls', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const js = readFileSync(join(here, '../../wailsjs/go/main/App.js'), 'utf-8');
    const arity = (fn: string) => {
        const m = js.match(new RegExp(`export function ${fn}\\(([^)]*)\\)`));
        if (!m) return null;
        return m[1].trim() === '' ? 0 : m[1].split(',').length;
    };
    const expected: Record<string, number> = {
        DeleteObjectWithUID: 4,
        ForceDeletePodWithUID: 3,
        EvictPodWithUID: 3,
        DeleteCustomResourceWithUID: 6,
        DeleteCRDWithUID: 2,
    };
    for (const [fn, n] of Object.entries(expected)) {
        it(`${fn} takes ${n} args`, () => expect(arity(fn)).toBe(n));
    }
});
