export interface Sample { timestamp: number; value: number; contributors?: number }
export interface Reading { timestamp: number; cpu?: number; memory?: number }

function samples(points: Sample[] | null | undefined) {
    const byTime = new Map<number, number>();
    for (const point of points ?? []) {
        const t = Number(point?.timestamp);
        if (t > 0 && t < 8.64e15 && Number.isFinite(point?.value)) byTime.set(t, point.value);
    }
    return byTime;
}

/** A timestamp is an observation, not an array index. Never turn a gap into a zero. */
export function alignedReadings(cpu?: Sample[] | null, memory?: Sample[] | null): Reading[] {
    const left = samples(cpu);
    const right = samples(memory);
    return [...new Set([...left.keys(), ...right.keys()])].sort((a, b) => a - b)
        .map(timestamp => ({ timestamp, cpu: left.get(timestamp), memory: right.get(timestamp) }));
}

/** Only aggregate simultaneous, finite values. Duplicated samples are counted once per series. */
export function sumObserved(series: Array<Sample[] | undefined>): Sample[] {
    const byTime = new Map<number, Sample>();
    for (const points of series) {
        for (const [timestamp, value] of samples(points)) {
            const prev = byTime.get(timestamp);
            byTime.set(timestamp, { timestamp, value: (prev?.value ?? 0) + value, contributors: (prev?.contributors ?? 0) + 1 });
        }
    }
    return [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function closestReading(times: Reading[], target: number): number {
    let lo = 0, hi = times.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (times[mid].timestamp < target) lo = mid + 1; else hi = mid;
    }
    if (!lo || lo === times.length) return Math.min(lo, times.length - 1);
    return times[lo].timestamp - target < target - times[lo - 1].timestamp ? lo : lo - 1;
}

/** Use the same ordering, duplicate and invalid-value rules for plots and pins. */
export function orderedSamples(series?: Sample[] | null): Sample[] {
    return Array.from(samples(series), ([timestamp, value]) => ({ timestamp, value }))
        .sort((a, b) => a.timestamp - b.timestamp);
}

export interface TimeExtent { start: number; end: number }

export function timeExtent(readings: Reading[], overlays?: Sample[][]): TimeExtent | undefined {
    let start = readings[0]?.timestamp ?? Infinity;
    let end = readings[readings.length - 1]?.timestamp ?? -Infinity;
    for (const series of overlays ?? []) {
        for (const time of samples(series).keys()) {
            start = Math.min(start, time);
            end = Math.max(end, time);
        }
    }
    return start <= end ? { start, end } : undefined;
}

/** Position by elapsed time. Center an isolated sample when it is the only one. */
export function timeScale({ start, end }: TimeExtent, left: number, width: number) {
    const x = (timestamp: number) => left + width * (end === start ? .5 : (timestamp - start) / (end - start));
    const timeAt = (point: number) => start + (end - start) * ((point - left) / width);
    const labels = start === end ? [start] : width < 275 ? [start, end] : [start, (start + end) / 2, end];
    const ticks = labels.map(timestamp => ({ timestamp, x: x(timestamp) }));
    return { x, timeAt, ticks };
}
