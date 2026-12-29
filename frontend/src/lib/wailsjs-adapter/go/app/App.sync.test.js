import { describe, it, expect, vi } from 'vitest';
import { signatures } from '../../testService';
import app, * as adapter from './App';

describe('desktop service and browser adapter', () => {
    it('exports exactly the methods generated for the Go service', () => {
        const methods = Object.keys(signatures).sort();
        expect(methods).toContain('GetBulkInfo');
        expect(Object.keys(adapter).filter(key => key !== 'default').sort()).toEqual(methods);
    });

    it('resolves the desktop service at call time for both import styles', async () => {
        const ListContexts = vi.fn().mockResolvedValue(['offline']);
        vi.stubGlobal('window', { kubikles: { app: { ListContexts } } });
        try {
            await expect(adapter.ListContexts()).resolves.toEqual(['offline']);
            await expect(app.ListContexts()).resolves.toEqual(['offline']);
            expect(ListContexts).toHaveBeenCalledTimes(2);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
