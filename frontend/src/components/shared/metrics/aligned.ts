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
export function alignedReadings(cpu?: Sample[], memory?: Sample[]): Reading[] {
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
