export interface PodAlert {
    context: string;
    namespace: string;
    uid: string;
    name: string;
    reason: 'restart' | 'replacement' | 'ready';
    message: string;
    at: number;
}

export interface AlertGroup {
    key: string;
    latest: PodAlert;
    count: number;
    history: PodAlert[];
    unread: boolean;
}

// Bounded, session-only history. Readiness entries belong to an existing incident for this exact UID.
export function recordPodAlerts(groups: AlertGroup[], readings: PodAlert[]): AlertGroup[] {
    let next = groups;
    for (const alert of readings) {
        const { context, namespace, uid, reason } = alert;
        if (!context || !uid) continue;
        if (reason === 'ready') {
            for (const group of next) {
                if (group.latest.context !== context || group.latest.uid !== uid || group.history[0].reason === 'ready') continue;
                if (next === groups) next = groups.slice();
                next[next.indexOf(group)] = { ...group, history: [alert, ...group.history.slice(0, 19)] };
            }
            continue;
        }
        const key = JSON.stringify([context, namespace, uid, reason]);
        const previous = next.find(g => g.key === key);
        next = [{ key, latest: alert, unread: true, count: (previous?.count ?? 0) + 1,
            history: [alert, ...previous?.history.slice(0, 19) ?? []] }, ...next.filter(g => g.key !== key).slice(0, 99)];
    }
    return next;
}
