import { describe, expect, it } from 'vitest';
import { alignedReadings, closestReading, sumObserved } from './aligned';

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
