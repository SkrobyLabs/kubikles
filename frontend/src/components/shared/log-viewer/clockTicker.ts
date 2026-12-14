// One shared one-second timer for all log clocks. It runs only while a clock listens.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let snapshot = new Date();

export function subscribeClockTick(listener: () => void): () => void {
    listeners.add(listener);
    if (timer === undefined) {
        snapshot = new Date();
        timer = setInterval(() => {
            snapshot = new Date();
            for (const notify of [...listeners]) notify();
        }, 1000);
    }
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== undefined) {
            clearInterval(timer);
            timer = undefined;
        }
    };
}

export function getClockTick(): Date {
    // useSyncExternalStore needs the same object on repeated calls. Without a timer, refresh a stale snapshot only.
    const age = Date.now() - snapshot.getTime();
    // A negative age means the system clock moved back.
    if (timer === undefined && (age >= 1000 || age < 0)) snapshot = new Date();
    return snapshot;
}
