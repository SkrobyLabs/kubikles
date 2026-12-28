import { describe, expect, it } from 'vitest';
import { alignedReadings, closestReading, orderedSamples, sumObserved, timeExtent, timeScale } from './aligned';

describe('metric timeline', () => {
    it('aligns by time and preserves zeroes, absent samples and out-of-order input', () => {
        const result = alignedReadings([{ timestamp: 30, value: 0 }, { timestamp: 10, value: 500 }],
            [{ timestamp: 20, value: 7 }, { timestamp: 30, value: 8 }, { timestamp: 40, value: NaN }]);
        expect(result).toEqual([
            { timestamp: 10, cpu: 500 }, { timestamp: 20, memory: 7 }, { timestamp: 30, cpu: 0, memory: 8 },
        ]);
        expect(closestReading(result, 15)).toBe(0);
        expect(closestReading(result, 27)).toBe(2);
        expect(closestReading(result, 99)).toBe(2);
        expect(closestReading([], 99)).toBe(-1);
    });
    it('aggregates containers only once per timestamp and counts partial coverage', () => {
        expect(sumObserved([[{ timestamp: 12, value: 7 }], [{ timestamp: 10, value: 1 }, { timestamp: 10, value: 3 },
            { timestamp: 12, value: 4 }]])).toEqual([
                { timestamp: 10, value: 3, contributors: 1 }, { timestamp: 12, value: 11, contributors: 2 },
            ]);
    });
});

describe('history plot time scale', () => {
    it('preserves zeroes and the latest duplicate, and discards invalid samples before hit testing', () => {
        expect(orderedSamples([
            { timestamp: 60, value: 12 }, { timestamp: 10, value: 4 }, { timestamp: 60, value: 0 },
            { timestamp: 0, value: 5 }, { timestamp: 40, value: NaN },
        ])).toEqual([{ timestamp: 10, value: 4 }, { timestamp: 60, value: 0 }]);
    });

    it('uses elapsed time across both series and additional node signals', () => {
        const readings = alignedReadings([{ timestamp: 20, value: 2 }, { timestamp: 100, value: 1 }],
            [{ timestamp: 40, value: 3 }]);
        const extent = timeExtent(readings, [[{ timestamp: 120, value: 1 }]]);
        expect(extent).toEqual({ start: 20, end: 120 });
        const scale = timeScale(extent!, 70, 300);
        expect(scale.x(40)).toBe(130);
        expect(scale.timeAt(130)).toBe(40);
        expect(scale.ticks.map(t => t.timestamp)).toEqual([20, 70, 120]);
        expect(closestReading(readings, scale.timeAt(140))).toBe(1);
    });

    it('puts an isolated observation at the center with one tick and no invented interval', () => {
        const scale = timeScale({ start: 42, end: 42 }, 70, 200);
        expect(scale.ticks).toEqual([{ timestamp: 42, x: 170 }]);
        expect(scale.timeAt(211)).toBe(42);
        expect(timeExtent([])).toBeUndefined();
        expect(timeScale({ start: 40, end: 70 }, 70, 175).ticks).toHaveLength(2);
    });
});
