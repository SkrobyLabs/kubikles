import { afterEach, describe, expect, it, vi } from 'vitest';
import { customResourceItem, readFavourites, saveFavourites, toggleFavourite } from './sidebarFavourites';

describe('sidebar favourites', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('persists the same ordered list across contexts and removes a shortcut by its original key', () => {
        const storage = new Map<string, string>();
        vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
        saveFavourites(toggleFavourite(toggleFavourite(readFavourites(), 'pods'), 'deployments'));
        expect(readFavourites()).toEqual(['pods', 'deployments']);
        saveFavourites(toggleFavourite(readFavourites(), 'pods'));
        expect(readFavourites()).toEqual(['deployments']);
    });

    it('keeps the CRD key across versions while navigating to the current version', () => {
        const resource = { group: 'kafka.strimzi.io', plural: 'kafkanodepools', kind: 'KafkaNodePool', namespaced: true };
        const original = customResourceItem({ ...resource, version: 'v1beta2' });
        const current = customResourceItem({ ...resource, version: 'v1' });
        expect(current.id).toBe('cr:kafka.strimzi.io:v1:kafkanodepools:KafkaNodePool:true');
        expect(toggleFavourite([original.favouriteKey], current.favouriteKey)).toEqual([]);
        expect(customResourceItem({ ...resource, group: 'other.io', version: 'v1' }).favouriteKey)
            .not.toBe(original.favouriteKey);
    });

    it('ignores corrupted preferences', () => {
        vi.stubGlobal('localStorage', { getItem: () => '{' });
        expect(readFavourites()).toEqual([]);
    });
});
