import { beforeEach, describe, expect, it, vi } from 'vitest';

const runner = vi.hoisted(() => ({ slots: [] as any[], index: 0 }));
vi.mock('react', () => {
    const memo = (factory: () => any, deps: any[]) => {
        const index = runner.index++;
        const old = runner.slots[index];
        if (!old || deps.some((dep, i) => !Object.is(dep, old.deps[i]))) runner.slots[index] = { value: factory(), deps };
        return runner.slots[index].value;
    };
    return {
        useCallback: (fn: any, deps: any[]) => memo(() => fn, deps),
        useRef: (initial: any) => memo(() => ({ current: initial }), []),
        useState: (initial: any) => {
            const index = runner.index++;
            if (!(index in runner.slots)) {
                const slot: any = { value: typeof initial === 'function' ? initial() : initial };
                slot.set = (next: any) => { slot.value = typeof next === 'function' ? next(slot.value) : next; };
                runner.slots[index] = slot;
            }
            return [runner.slots[index].value, runner.slots[index].set];
        },
    };
});

const app = vi.hoisted(() => ({
    SaveYamlBackup: vi.fn(),
    DeleteObjectWithUID: vi.fn(async (..._a: any[]) => undefined),
}));
vi.mock('wailsjs/go/main/App', () => app);
vi.mock('wailsjs/go/models', () => ({ main: { YamlBackupEntry: class {} } }));
vi.mock('../utils/Logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { useBulkActions } from './useBulkActions';

const REPLACED = 'Pod web-1 was replaced since it was selected; nothing was deleted';
const item = (name: string, uid?: string, ns = 'ns') => ({ metadata: { name, namespace: ns, ...(uid ? { uid } : {}) } });

function mount(config: any) {
    runner.slots = [];
    const render = () => { runner.index = 0; return useBulkActions(config); };
    return { render };
}

beforeEach(() => { app.DeleteObjectWithUID.mockReset(); app.DeleteObjectWithUID.mockResolvedValue(undefined); });

describe('useBulkActions identity checks', () => {
    it('deletes items with a uid through the checked call and others by name', async () => {
        const deleteApi = vi.fn(async () => undefined);
        const { render } = mount({ resourceLabel: 'Pod', resourceType: 'pods', isNamespaced: true, deleteApi, getYamlApi: vi.fn() });
        render().openBulkDelete([]);
        await render().confirmBulkAction([item('a', 'u-a'), item('b')]);
        expect(app.DeleteObjectWithUID).toHaveBeenCalledTimes(1);
        expect(app.DeleteObjectWithUID).toHaveBeenCalledWith('Pod', 'ns', 'a', 'u-a');
        expect(deleteApi).toHaveBeenCalledTimes(1);
        expect(deleteApi).toHaveBeenCalledWith('ns', 'b');
    });

    it('works on identity items of a windowed list (uid only, no spec)', async () => {
        const { render } = mount({ resourceLabel: 'StatefulSet', resourceType: 'statefulsets', isNamespaced: true, deleteApi: vi.fn(), getYamlApi: vi.fn() });
        render().openBulkDelete([]);
        await render().confirmBulkAction([{ metadata: { uid: 'u9', name: 'db', namespace: 'prod' } }]);
        expect(app.DeleteObjectWithUID).toHaveBeenCalledWith('StatefulSet', 'prod', 'db', 'u9');
    });

    it('passes an empty namespace for cluster-scoped kinds', async () => {
        const { render } = mount({ resourceLabel: 'Node', resourceType: 'nodes', isNamespaced: false, deleteApi: vi.fn(), getYamlApi: vi.fn() });
        render().openBulkDelete([]);
        await render().confirmBulkAction([item('n1', 'u-n', 'ignored')]);
        expect(app.DeleteObjectWithUID).toHaveBeenCalledWith('Node', '', 'n1', 'u-n');
    });

    it('continues past a replaced object and reports it as skipped, not failed', async () => {
        app.DeleteObjectWithUID
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(REPLACED)
            .mockResolvedValueOnce(undefined);
        const { render } = mount({ resourceLabel: 'Pod', resourceType: 'pods', isNamespaced: true, deleteApi: vi.fn(), getYamlApi: vi.fn() });
        render().openBulkDelete([]);
        await render().confirmBulkAction([item('web-0', 'u0'), item('web-1', 'u1'), item('web-2', 'u2')]);
        const { results, status } = render().bulkProgress;
        expect(status).toBe('complete');
        expect(app.DeleteObjectWithUID).toHaveBeenCalledTimes(3);
        expect(results.map((r: any) => [r.name, r.success, !!r.skipped])).toEqual([
            ['web-0', true, false],
            ['web-1', false, true],
            ['web-2', true, false],
        ]);
        expect(results[1].message).toContain('was replaced since it was selected');
    });

    it('still reports ordinary errors as failures', async () => {
        app.DeleteObjectWithUID.mockRejectedValueOnce('forbidden');
        const { render } = mount({ resourceLabel: 'Pod', resourceType: 'pods', isNamespaced: true, deleteApi: vi.fn(), getYamlApi: vi.fn() });
        render().openBulkDelete([]);
        await render().confirmBulkAction([item('a', 'u')]);
        const r = render().bulkProgress.results[0];
        expect(r.success).toBe(false);
        expect(r.skipped).toBeFalsy();
    });

    it('does not use the generic kind lookup when an explicit checked api is given (custom resources)', async () => {
        const deleteApiWithUid = vi.fn(async () => undefined);
        const { render } = mount({ resourceLabel: 'Job', resourceType: 'jobs', isNamespaced: true, deleteApi: vi.fn(), deleteApiWithUid, getYamlApi: vi.fn() });
        render().openBulkDelete([]);
        await render().confirmBulkAction([item('j', 'u')]);
        expect(deleteApiWithUid).toHaveBeenCalledWith('ns', 'j', 'u');
        expect(app.DeleteObjectWithUID).not.toHaveBeenCalled();
    });

    it('uses the checked variant of a custom action', async () => {
        const evict = vi.fn(async () => undefined);
        const evictChecked = vi.fn(async () => undefined);
        const { render } = mount({
            resourceLabel: 'Pod', resourceType: 'pods', isNamespaced: true, deleteApi: vi.fn(),
            customApis: { evict }, customApisWithUid: { evict: evictChecked }, getYamlApi: vi.fn(),
        });
        render().openBulkCustomAction([], 'evict');
        await render().confirmBulkAction([item('a', 'u1'), item('b')]);
        expect(evictChecked).toHaveBeenCalledWith('ns', 'a', 'u1');
        expect(evict).toHaveBeenCalledWith('ns', 'b');
    });

    it('does not use the checked call for resource types without a kind', async () => {
        const deleteApi = vi.fn(async () => undefined);
        const { render } = mount({ resourceLabel: 'Helm release', resourceType: 'helmreleases', isNamespaced: true, deleteApi, getYamlApi: vi.fn() });
        render().openBulkDelete([]);
        await render().confirmBulkAction([item('r', 'u')]);
        expect(deleteApi).toHaveBeenCalledWith('ns', 'r');
        expect(app.DeleteObjectWithUID).not.toHaveBeenCalled();
    });
});
