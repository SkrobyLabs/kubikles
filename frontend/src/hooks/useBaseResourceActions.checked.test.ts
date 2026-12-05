import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({
    openModal: vi.fn(),
    closeModal: vi.fn(),
    addNotification: vi.fn(),
}));
vi.mock('../context', () => ({
    useUI: () => ({ openTab: vi.fn(), closeTab: vi.fn(), openModal: ui.openModal, closeModal: ui.closeModal }),
    useK8s: () => ({ currentContext: 'ctx' }),
    useNotification: () => ({ addNotification: ui.addNotification }),
}));
vi.mock('../components/lazy', () => ({ LazyYamlEditor: () => null, LazyDependencyGraph: () => null }));
vi.mock('../utils/resourceIcons', () => ({ getResourceIcon: () => null }));
vi.mock('../utils/Logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// The hook is called outside React here; link opener registration needs a mounted component,
// so a spy records the registrations instead.
const links = vi.hoisted(() => ({ useLinkOpener: vi.fn() }));
vi.mock('../lib/links/openers', () => links);
const app = vi.hoisted(() => ({ DeleteObjectWithUID: vi.fn(async (..._a: any[]) => undefined) }));
vi.mock('wailsjs/go/main/App', () => app);

import { useBaseResourceActions } from './useBaseResourceActions';

const REPLACED = 'StatefulSet db was replaced since it was selected; nothing was deleted';

function deleteHandler(resourceType: string, resourceLabel: string, isNamespaced = true) {
    const deleteFn = vi.fn(async (_r: any) => undefined);
    const base = useBaseResourceActions<any>({
        resourceType, resourceLabel, DetailsComponent: () => null, detailsPropName: 'x', isNamespaced,
    });
    return { deleteFn, handle: base.createDeleteHandler(deleteFn) };
}

async function confirm() {
    const calls = ui.openModal.mock.calls;
    const modal = calls[calls.length - 1][0];
    await modal.onConfirm();
}

beforeEach(() => {
    ui.openModal.mockClear(); ui.closeModal.mockClear(); ui.addNotification.mockClear();
    app.DeleteObjectWithUID.mockReset(); app.DeleteObjectWithUID.mockResolvedValue(undefined);
});

describe('createDeleteHandler identity check', () => {
    it('deletes by uid when the resource carries one', async () => {
        const { handle, deleteFn } = deleteHandler('statefulset', 'StatefulSet');
        handle({ metadata: { name: 'db', namespace: 'prod', uid: 'u1' } });
        await confirm();
        expect(app.DeleteObjectWithUID).toHaveBeenCalledWith('StatefulSet', 'prod', 'db', 'u1');
        expect(deleteFn).not.toHaveBeenCalled();
        expect(ui.closeModal).toHaveBeenCalled();
    });

    it('uses the legacy delete function without a uid', async () => {
        const { handle, deleteFn } = deleteHandler('statefulset', 'StatefulSet');
        const res = { metadata: { name: 'db', namespace: 'prod' } };
        handle(res);
        await confirm();
        expect(deleteFn).toHaveBeenCalledWith(res);
        expect(app.DeleteObjectWithUID).not.toHaveBeenCalled();
    });

    it('sends an empty namespace for cluster-scoped kinds', async () => {
        const { handle } = deleteHandler('node', 'Node', false);
        handle({ metadata: { name: 'n1', namespace: 'stray', uid: 'u2' } });
        await confirm();
        expect(app.DeleteObjectWithUID).toHaveBeenCalledWith('Node', '', 'n1', 'u2');
    });

    it('turns a precondition failure into a clear warning and closes the dialog', async () => {
        app.DeleteObjectWithUID.mockRejectedValueOnce(REPLACED);
        const { handle } = deleteHandler('statefulset', 'StatefulSet');
        handle({ metadata: { name: 'db', namespace: 'prod', uid: 'old' } });
        await confirm();
        expect(ui.closeModal).toHaveBeenCalled();
        expect(ui.addNotification).toHaveBeenCalledWith(expect.objectContaining({
            type: 'warning',
            message: expect.stringContaining('was replaced since it was selected; nothing was deleted'),
        }));
    });

    it('keeps reporting other errors as errors', async () => {
        app.DeleteObjectWithUID.mockRejectedValueOnce('forbidden');
        const { handle } = deleteHandler('statefulset', 'StatefulSet');
        handle({ metadata: { name: 'db', namespace: 'prod', uid: 'u' } });
        await confirm();
        expect(ui.addNotification).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    });
});

describe('Kubikles link openers', () => {
    it('registers details, edit and deps under the list view of the kind', () => {
        links.useLinkOpener.mockClear();
        const base = useBaseResourceActions<any>({
            resourceType: 'statefulset', resourceLabel: 'StatefulSet', DetailsComponent: () => null, detailsPropName: 'x', isNamespaced: true,
        });
        expect(links.useLinkOpener.mock.calls).toEqual([
            ['statefulsets', 'details', base.handleShowDetails],
            ['statefulsets', 'edit', base.handleEditYaml],
            ['statefulsets', 'deps', base.handleShowDependencies],
        ]);
    });

    it('registers nothing useful for a label without a list view', () => {
        links.useLinkOpener.mockClear();
        useBaseResourceActions<any>({
            resourceType: 'thing', resourceLabel: 'Network Thing', DetailsComponent: () => null, detailsPropName: 'x', isNamespaced: true,
        });
        expect(links.useLinkOpener.mock.calls.every(([view]) => view === undefined)).toBe(true);
    });
});
