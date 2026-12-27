export function eventCount(event: any): number {
    const value = Number(event.series?.count ?? event.count ?? event.deprecatedCount);
    return value > 0 && Number.isFinite(value) ? value : 1;
}

function validTime(...raw: unknown[]): number | undefined {
    for (const value of raw) {
        const t = typeof value === 'string' ? Date.parse(value) : NaN;
        if (t > 0 && Number.isFinite(t)) return t;
    }
}

export function eventBounds(event: any) {
    const first = validTime(event.firstTimestamp, event.deprecatedFirstTimestamp, event.eventTime);
    const last = validTime(event.series?.lastObservedTime, event.lastTimestamp, event.deprecatedLastTimestamp);
    const single = eventCount(event) === 1;
    return { first: first ?? (single ? last : undefined), last: last ?? (single ? first : undefined) };
}

export function involved(event: any) {
    const ref = event.involvedObject || event.regarding || {};
    return { kind: ref.kind || 'Unknown', name: ref.name || event.metadata?.name || 'Unknown',
        uid: ref.uid as string | undefined, namespace: ref.namespace as string | undefined,
        field: (ref.fieldPath || '') as string };
}

export function eventGroups(events: any[]) {
    type Group = { id: string; target: ReturnType<typeof involved>; events: any[]; count: number; warnings: number; last: number };
    const groups = new Map<string, Group>();
    for (const event of events) {
        const target = involved(event);
        const id = JSON.stringify([target.kind, target.namespace || event.metadata?.namespace, target.name, target.uid]);
        const group: Group = groups.get(id) || { id, target, events: [], count: 0, warnings: 0, last: 0 };
        group.events.push(event);
        group.count += eventCount(event);
        if (event.type === 'Warning') group.warnings += eventCount(event);
        group.last = Math.max(group.last, eventBounds(event).last ?? eventBounds(event).first ?? 0);
        groups.set(id, group);
    }
    return Array.from(groups.values()).map(group => ({
        ...group, events: group.events.sort((a, b) => (eventBounds(b).last || 0) - (eventBounds(a).last || 0)),
    })).sort((a, b) => b.last - a.last);
}

export function eventsFor(events: any[], kind: string, item: any) {
    return events.filter(e => {
        const ref = involved(e);
        return ref.kind === kind && ref.name === item.metadata?.name &&
            (!ref.uid || !item.metadata?.uid || ref.uid === item.metadata.uid) &&
            (!item.metadata?.namespace || (ref.namespace || e.metadata?.namespace) === item.metadata.namespace);
    });
}
