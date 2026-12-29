import React from 'react';
import { createRoot } from 'react-dom/client';
import { cluster } from './context';
import '../../src/index.css';

const query = new URLSearchParams(location.search);
const time = (i: number) => new Date(Date.UTC(2026, 0, 3, 14, 20, 18, 374) + i).toISOString();
const messages = [
    '{"schema":"example.v1","timestamp":"2026-01-03T14:20:18.3741091Z","service":"checkout","level":"Information","message":"UTC \\u002B00:00","source":"Example.Checkout.Worker","correlation_id":"001","request":{"status":200}}',
    JSON.stringify({ service: 'checkout', level: 'Error', message: 'Timeout\n' + 'x'.repeat(1800) + ' end of message',
        exception: 'Long stack\n  at worker()', source: 'Example.Inventory.Worker', correlation_id: '001', request: { status: 500 } }),
    'level=warn msg="retry later" correlation_id=002',
    '\x1b[32mplain startup\x1b[0m',
    '{"msg":"truncated"',
];
const history = Number(query.get('history') ?? 0);
const entries = Array.from({ length: history }, (_, i) => JSON.stringify({ msg: 'entry ' + i, level: 'info' })).concat(messages);
const batch = (prefix = '') => entries.map((message, i) => `${time(i)} ${prefix}${message}`).join('\n');
const listeners = new Map<string, (data: unknown) => void>();
const fixture = {
    copied: '', saved: '', started: 0, polled: 0, fetched: 0, previous: false,
    append(count: number) {
        const lines = Array.from({ length: count }, (_, i) => `${time(10000 + i)} {"msg":"new ${i}","fresh":true,"service":"store"}`);
        listeners.get('log-stream-batch')?.({ streamId: 'demo', lines });
    },
};
const start = () => { fixture.started++; return 'demo'; };
const before = () => ({ logs: history ? time(-1) + ' {"msg":"older history"}' : '', hasMore: false });
const app = {
    GetPodLogs: (_ns: string, _pod: string, _container: string, _ts: boolean, previous: boolean) => {
        fixture.fetched++;
        fixture.previous = previous;
        return previous ? time(-1) + ' {"msg":"previous container"}' : batch();
    },
    GetPodLogsBefore: before, GetAllPodsLogsBefore: before, GetAllContainersLogsBefore: before,
    GetPodLogsAfter: () => ({ logs: time(5000 + fixture.polled++) + ' {"msg":"polled"}', hasMore: false }),
    GetAllPodsLogsAfter: () => ({ logs: time(5000 + fixture.polled++) + ' [pod-a/sidecar] {"msg":"polled"}', hasMore: false }),
    GetAllPodsLogs: (_ns: string, _pairs: unknown, all: boolean) => batch(all ? '[pod-a/sidecar] ' : '[pod-a] '),
    GetAllContainersLogs: () => batch('[sidecar] '),
    GetAllPodLogs: () => batch(),
    StartLogStream: start, StartAllPodsLogStream: start, StartAllContainersLogStream: start,
    StopLogStream: () => undefined,
    SavePodLogs: (value: string) => { fixture.saved = value; },
    GetBulkInfo: () => null,
    ListPods: () => [{ metadata: { namespace: 'demo', name: 'pod-a' } }],
    GetMultiPodLogs: () => messages.map((message, i) => ({
        podName: i % 2 ? 'pod-b' : 'pod-a', container: 'app', timestamp: time(i), message,
    })),
};
Object.assign(window, {
    kubikles: { app, runtime: {
        Events: { OnMultiple(name: string, dispatch: (event: { data: unknown[] }) => void) {
            listeners.set(name, data => dispatch({ data: [data] }));
            return () => listeners.delete(name);
        } },
        Clipboard: { SetText(text: string) { fixture.copied = text; } },
    } },
    logsFixture: fixture,
});

async function mount() {
    const { default: LogViewer } = await import('../../src/components/shared/log-viewer/LogViewer');
    const { default: MultiLogViewer } = await import('../../src/features/diagnostics/MultiLogViewer');
    const root = createRoot(document.getElementById('root')!);
    const props = {
        namespace: 'demo', pod: 'pod-a', containers: ['app', 'sidecar'], siblingPods: ['pod-a', 'pod-b'],
        ownerName: query.get('workload') || 'checkout', tabContext: cluster.currentContext,
    };
    const render = (active: boolean) => root.render(
        <React.StrictMode>
            {query.has('snapshot') ? <MultiLogViewer initialPodNames={['pod-a']} />
                : <LogViewer {...props} isActive={active} />}
        </React.StrictMode>,
    );
    Object.assign(fixture, {
        switchContext(context: string) { cluster.currentContext = context; render(true); },
        active(active: boolean) { document.getElementById('root')!.hidden = !active; render(active); },
    });
    render(true);
}
void mount();
