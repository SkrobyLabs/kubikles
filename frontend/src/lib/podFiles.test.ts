import { describe, expect, it } from 'vitest';
import { canChangePath, fileStorage, mountAt, transferFiles } from './podFiles';

describe('pod file destinations', () => {
    it('uses the innermost mount, protects its ancestors and handles read-only roots', () => {
        const { app } = fileStorage({ spec: {
            containers: [{ name: 'app', securityContext: { readOnlyRootFilesystem: true }, volumeMounts: [
                { name: 'data', mountPath: '/srv/cache/' }, { name: 'token', mountPath: '/srv/cache/access' },
            ] }],
            volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'disk' } }, { name: 'token', projected: {} }],
        } });
        expect(mountAt(app, '/srv/cache/file')?.source).toBe('disk');
        expect(canChangePath(app, '/srv/cache/file')).toBe(true);
        expect(mountAt(app, '/srv/cache/access/token')?.sensitive).toBe(true);
        for (const path of ['/', '/srv', '/srv/cache', '/srv/cache/access/token', '/srv/cache-2/file']) {
            expect(canChangePath(app, path)).toBe(false);
        }
    });

    it('reviews conflicts by destination name and skips a duplicate from another directory', () => {
        const rows = transferFiles(['C:\\work\\a.csv', '/home/a.csv', '/home/b.csv'], ['a.csv']);
        expect(rows.map(r => [r.name, r.conflict, r.duplicate])).toEqual([
            ['a.csv', true, false], ['a.csv', true, true], ['b.csv', false, false],
        ]);
    });
});
