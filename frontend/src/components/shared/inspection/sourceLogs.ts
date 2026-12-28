export interface SourceLine {
    namespace?: string;
    podName: string;
    container: string;
    sourceState?: string;
    message: string;
    timestamp?: string;
    color?: string;
}

export const sourcePod = (line: SourceLine) => [line.namespace, line.podName].filter(Boolean).join('/');
export const sourceName = (line: SourceLine) => [sourcePod(line), line.container].filter(Boolean).join('/');

export const sourceLevels = ['Error', 'Warning', 'Info', 'Debug', 'Unspecified'] as const;

// Only accept explicit levels. A sentence containing "no error" does not
// identify its own severity. Unknown formats stay available as Unspecified.
export function sourceLevel(plain: string, reportedLevel?: string): typeof sourceLevels[number] {
    const line = plain.trimStart();
    let level: unknown = reportedLevel;
    if (!reportedLevel && line.startsWith('{')) {
        try {
            const fields = JSON.parse(line);
            level = fields.level ?? fields.severity ?? fields.severityText;
        } catch { return 'Unspecified'; }
    } else if (!reportedLevel) {
        const head = line.replace(/^\d{4}-\d\d-\d\d[T ][\d:.+-]+Z?\s+/, '');
        level = /^(?:\[)?(fatal|panic|critical|error|warn(?:ing)?|info|debug|trace)(?=$|[\s\]:])/i.exec(head)?.[1]
            ?? /^(?:time(?:stamp)?=\S+\s+)?(?:level|severity)=["']?([a-z]+)["']?(?=\s|$)/i.exec(head)?.[1];
    }
    switch (typeof level === 'string' ? level.toLowerCase() : '') {
        case 'fatal': case 'panic': case 'critical': case 'err': case 'error': return 'Error';
        case 'warn': case 'warning': return 'Warning';
        case 'information': case 'info': return 'Info';
        case 'verbose': case 'debug': case 'trace': return 'Debug';
        default: return 'Unspecified';
    }
}

// k8s timestamps can have sub-millisecond precision. Use that precision to
// order lines from different containers which arrived in the same millisecond.
function byTime(a: SourceLine, b: SourceLine) {
    const x = a.timestamp || '', y = b.timestamp || '';
    const ms = Date.parse(x) - Date.parse(y);
    if (ms || x === y) return ms || 0;
    const fraction = (s: string) => (s.split('.')[1]?.match(/^\d+/)?.[0] || '').padEnd(9, '0');
    return fraction(x).localeCompare(fraction(y));
}

// Polls overlap. Remove only as many copies of each line as were seen
// previously. Identical lines in a single response are legitimate.
export function mergeLogBatch<T extends SourceLine>(previous: T[], incoming: T[], limit = Infinity) {
    const seen = new Map<string, number>();
    const key = (line: SourceLine) => JSON.stringify([sourceName(line), line.timestamp, line.message]);
    for (const line of previous) {
        const id = key(line);
        seen.set(id, (seen.get(id) || 0) + 1);
    }
    const next = [...previous];
    for (const line of incoming) {
        if (line.sourceState) continue;
        const id = key(line), count = seen.get(id) || 0;
        if (count) seen.set(id, count - 1);
        else next.push(line);
    }
    next.sort(byTime);
    return next.slice(-limit);
}

export function logQueries(namespaces: string[], pods: string[], selector: string | null) {
    const all = namespaces.includes('*') || namespaces.length === 0;
    if (selector !== null) {
        const labels: Record<string, string> = Object.create(null);
        for (const pair of selector.split(',')) {
            const [key, value, extra] = pair.trim().split('=').map(x => x.trim());
            if (!key || value === undefined || extra !== undefined) throw new Error('Use comma-separated key=value labels');
            labels[key] = value;
        }
        return (all ? [''] : namespaces).map(namespace => ({ namespace, labels, names: [] as string[] }));
    }
    if (!pods.length) throw new Error('Select at least one pod');
    const byScope = new Map<string, string[]>();
    for (const pod of new Set(pods)) {
        const parts = pod.split('/');
        const name = parts.pop()!;
        const scope = parts[0] || (!all && namespaces.length === 1 ? namespaces[0] : '');
        if (!scope || !name || parts.length > 1 || (!all && !namespaces.includes(scope))) {
            throw new Error('Reselect pods in the current namespaces');
        }
        byScope.set(scope, [...byScope.get(scope) || [], name]);
    }
    return Array.from(byScope, ([namespace, names]) => ({ namespace, labels: {}, names }));
}
