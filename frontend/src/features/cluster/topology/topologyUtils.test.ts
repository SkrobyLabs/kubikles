import { describe, expect, it } from 'vitest';

import { cardHeight, computeGridPositions, getPodResourceRequests, computeResourceMaxes, sortPods, getPodSquareColor } from './topologyUtils';

describe('getPodResourceRequests', () => {
    it('includes pod-level requests and overhead', () => {
        const pod = {
            spec: {
                containers: [{ name: 'main', resources: {} }],
                resources: {
                    requests: {
                        cpu: '2',
                        memory: '1Gi',
                    },
                },
                overhead: {
                    cpu: '50m',
                    memory: '10Mi',
                },
            },
        };

        expect(getPodResourceRequests(pod)).toEqual({
            cpuMillis: 2050,
            memBytes: 1034 * 1024 ** 2,
        });
    });

    it('uses the max of pod, container, and init container requests', () => {
        const pod = {
            spec: {
                containers: [
                    { name: 'main', resources: { requests: { cpu: '400m', memory: '128Mi' } } },
                    { name: 'sidecar', resources: { requests: { cpu: '300m', memory: '128Mi' } } },
                ],
                initContainers: [
                    { name: 'init', resources: { requests: { cpu: '900m', memory: '64Mi' } } },
                ],
                resources: {
                    requests: {
                        cpu: '500m',
                        memory: '512Mi',
                    },
                },
            },
        };

        expect(getPodResourceRequests(pod)).toEqual({
            cpuMillis: 900,
            memBytes: 512 * 1024 ** 2,
        });
    });

    it('adds restartable init sidecars to app container requests', () => {
        const pod = {
            spec: {
                containers: [
                    { name: 'main', resources: { requests: { cpu: '500m', memory: '128Mi' } } },
                ],
                initContainers: [
                    { name: 'log-sidecar', restartPolicy: 'Always', resources: { requests: { cpu: '200m', memory: '64Mi' } } },
                ],
            },
        };

        expect(getPodResourceRequests(pod)).toEqual({
            cpuMillis: 700,
            memBytes: 192 * 1024 ** 2,
        });
    });

    it('includes earlier sidecars with later init container requests', () => {
        const pod = {
            spec: {
                containers: [
                    { name: 'main', resources: { requests: { cpu: '500m', memory: '128Mi' } } },
                ],
                initContainers: [
                    { name: 'log-sidecar', restartPolicy: 'Always', resources: { requests: { cpu: '200m', memory: '64Mi' } } },
                    { name: 'setup', resources: { requests: { cpu: '800m', memory: '256Mi' } } },
                ],
            },
        };

        expect(getPodResourceRequests(pod)).toEqual({
            cpuMillis: 1000,
            memBytes: 320 * 1024 ** 2,
        });
    });
});

it('keeps CPU and memory request maps distinct from live commitment', () => {
    const pod = (name: string, cpu: string, memory: string) => ({
        metadata: { name, namespace: 'shop' }, spec: { containers: [{ resources: { requests: { cpu, memory } } }] },
    });
    const cpuPod = pod('c', '2', '5Mi');
    const memoryPod = pod('m', '100m', '4Gi');
    const pods = [memoryPod, cpuPod];
    const max = computeResourceMaxes(pods);
    const metrics = { 'shop/m': { cpuCommitted: 5000, memCommitted: 999999 } };
    expect(sortPods(pods, 'cpu', max, metrics)[0]).toBe(cpuPod);
    expect(sortPods(pods, 'memory', max, metrics)[0]).toBe(memoryPod);
    expect(getPodSquareColor(memoryPod, 'cpu', max, metrics)).toBe('#3b82f6');
    expect(getPodSquareColor(memoryPod, 'memory', max, metrics)).toBe('#ef4444');
});

describe('topology grid', () => {
    it('allows a measured card to grow its row without shrinking unmeasured rows', () => {
        const counts = [20, 110, 2, 3, 4, 5, 6];
        const estimated = computeGridPositions(counts);
        const measured = computeGridPositions(counts, [405, 340, 0, 50]);
        expect(measured[3].y).toBe(405 + 28);
        expect(measured[6].y - measured[3].y).toBe(estimated[6].y - estimated[3].y);
    });

    it('leaves room for the busiest node in a row at either zoom level', () => {
        const grid = computeGridPositions([1, 100, 0, 1, 3, 5, 8]);
        expect(grid).toHaveLength(7);
        expect(grid[0].y).toBe(0);
        expect(grid[1].x).toBeGreaterThan(280);
        expect(grid[3].y).toBeGreaterThan(cardHeight(100, 'medium'));
        expect(grid[3].y).toBeGreaterThan(cardHeight(100, 'close'));
        expect(grid[6].y - grid[3].y).toBeLessThan(grid[3].y);
        expect(computeGridPositions([])).toEqual([]);
    });
});
