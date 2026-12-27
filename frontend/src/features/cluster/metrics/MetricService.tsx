import { useState } from 'react';
import type { app, k8s } from 'wailsjs/go/models';
import { TestMetricsService } from 'wailsjs/go/app/App';
import { backendNames } from '~/hooks/useMetricSources';

type Endpoint = k8s.MetricEndpoint;
export type Backend = keyof typeof backendNames;
type Source = app.MetricSource;
type Selection = (purpose: string, sourceID: string) => void;
type Editing = { data: app.MetricSources; busy: boolean; select: Selection };
const ports = { prometheus: 9090, vmsingle: 8428, vmcluster: 8481 };

export function newService(backend: Backend): Endpoint {
    return { backend, namespace: '', service: '', port: ports[backend] };
}

export function route(endpoint: Endpoint, prefix?: string) {
    const { namespace, service, port, backend, tenant } = endpoint;
    const path = prefix || (backend === 'vmcluster' ? '/select/' + (tenant || '<account ID>') + '/prometheus' :
        backend === 'vmsingle' ? '/prometheus' : '');
    return 'POST /api/v1/namespaces/' + (namespace || '<namespace>') + '/services/' + (service || '<service>') +
        ':' + (port || '<port>') + '/proxy' + path + '/api/v1/query_range';
}

export function checkedAt(ms?: number) {
    return ms ? new Date(ms).toLocaleTimeString() : '';
}

export function ServiceResult({ data, source, busy, select, edit, openUI }: Editing & {
    source: Source; edit?: (e: Endpoint) => void; openUI?: (e: Endpoint) => void;
}) {
    const { check, endpoint, id } = source;
    const { namespace, service, port, backend, tenant } = endpoint;
    const missingTenant = backend === 'vmcluster' && !tenant;
    const live = check.instant && check.cpu && check.memory && !check.usageProblem;
    const history = check.instant && check.range;
    const isLive = data.live.sourceID === id && data.live.manual;
    const isHistory = data.history.sourceID === id && data.history.manual;
    const [purpose, setPurpose] = useState(() => {
        if (isLive && !isHistory && live) return 'live';
        if (isHistory && !isLive && history) return 'history';
        return live && history ? 'both' : live ? 'live' : 'history';
    });
    const pinned = purpose === 'both' ? isLive && isHistory : purpose === 'live' ? isLive : isHistory;
    const reasons = missingTenant ? ['Tenant required'] : [
        check.problem, check.rangeProblem && 'History unavailable · ' + check.rangeProblem, check.usageProblem,
    ].filter(Boolean);
    const title = backendNames[backend as Backend];
    return <article className="metric-service" aria-label={namespace + '/' + service + (tenant ? ' tenant ' + tenant : '')}>
        <div className="metric-row">
            <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                    <strong>{title}</strong>
                    {tenant && <span className="metric-badge">Tenant {tenant}</span>}
                    {isLive && <span className="metric-badge">Live</span>}
                    {isHistory && <span className="metric-badge">History</span>}
                </div>
                <code className="my-1 block break-all text-xs text-gray-400">{namespace}/{service}:{port}</code>
            </div>
            {!data.managed && <div className="flex flex-wrap items-center gap-2">
                {edit && (!check.instant || backend === 'vmcluster') && <button type="button" disabled={busy}
                    onClick={() => edit(endpoint)}>{missingTenant ? 'Enter tenant' : 'Edit and test'}</button>}
                {(history || live) && <>
                    <select aria-label={'Use ' + service + ' for'} value={purpose} disabled={busy}
                        onChange={event => setPurpose(event.target.value)}>
                        {history && live && <option value="both">Live and history</option>}
                        {history && <option value="history">History only</option>}
                        {live && <option value="live">Live only</option>}
                    </select>
                    <button type="button" className="metric-primary" disabled={busy || pinned}
                        onClick={() => select(purpose, id)}>{pinned ? 'Selected' : 'Use for this context'}</button>
                </>}
            </div>}
        </div>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-gray-400">
            {check.instant && <span className="text-emerald-400">Instant verified</span>}
            {history && <span className="text-emerald-400">Range verified</span>}
            {check.verifiedAt && <span>Checked at {checkedAt(check.verifiedAt)}</span>}
            {check.sampleAt && <span>Sample at {checkedAt(check.sampleAt)}</span>}
            {reasons.map((msg, i) => <span className="text-amber-400" key={i}>{msg}</span>)}
        </div>
        <details className="mt-2 text-xs text-gray-400">
            <summary>Details</summary>
            <p className="mt-2">{source.evidence}</p>
            <code className="my-2 block break-all">{route(endpoint, source.prefix)}</code>
            {check.instant && <p>CPU series {check.cpu ? 'present' : 'missing'} · Memory series {check.memory ? 'present' : 'missing'}</p>}
            {!data.managed && backend === 'prometheus' && openUI && check.instant && <button type="button" className="mt-2"
                disabled={busy} onClick={() => openUI(endpoint)}>Open Prometheus UI via port-forward</button>}
        </details>
    </article>;
}

export function ManualService({ initial, backends, close, ...props }: Editing & {
    initial: Endpoint; backends: Backend[]; close: () => void;
}) {
    const [endpoint, setEndpoint] = useState(initial);
    const [result, setResult] = useState<Source>();
    const [testing, setTesting] = useState(false);
    const [error, setError] = useState('');
    const { backend, service, namespace, port, tenant } = endpoint;
    function update(change: Partial<Endpoint>) {
        setEndpoint({ ...endpoint, ...change });
        setResult(undefined);
        setError('');
    }
    const test = async () => {
        setTesting(true);
        setError('');
        setResult(undefined);
        try {
            setResult(await TestMetricsService(props.data.context, props.data.generation, endpoint));
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setTesting(false);
        }
    };
    return <form className="metric-manual" onSubmit={event => { event.preventDefault(); void test(); }}>
        <div className="metric-row">
            <strong>Enter Service manually</strong>
            <button type="button" onClick={close}>Cancel</button>
        </div>
        <p className="my-2 text-xs text-gray-400">Tests one Service through this context’s Kubernetes API. No permission to list Services is needed.</p>
        <fieldset disabled={props.busy || testing} className="metric-fields">
            <label>Provider<select value={backend} onChange={event => {
                const next = event.target.value as Backend;
                update({ backend: next, port: ports[next], tenant: undefined });
            }}>
                {backends.map(name => <option key={name} value={name}>{backendNames[name]}</option>)}
            </select></label>
            <label>Namespace<input autoFocus={!!tenant || backend !== 'vmcluster'} required maxLength={63} value={namespace}
                placeholder="monitoring" onChange={event => update({ namespace: event.target.value.trim() })} /></label>
            <label>Service<input required maxLength={63} value={service} placeholder="Service name"
                onChange={event => update({ service: event.target.value.trim() })} /></label>
            <label>Port<input type="number" required min={1} max={65535} value={port || ''}
                onChange={event => update({ port: Number(event.target.value) })} /></label>
            {backend === 'vmcluster' && <label>Tenant account ID<input autoFocus required maxLength={10} pattern="0|[1-9][0-9]*"
                inputMode="numeric" placeholder="Required" value={tenant ?? ''} onChange={event => update({ tenant: event.target.value.trim() })} /></label>}
        </fieldset>
        <div className="metric-row mt-3">
            <code className="min-w-0 flex-1 break-all text-xs text-gray-400">{route(endpoint)}</code>
            <button type="submit" disabled={props.busy || testing || !namespace || !service || !port || (backend === 'vmcluster' && !tenant)}>
                {testing ? 'Testing…' : 'Test'}
            </button>
        </div>
        {error && <p className="mt-3 text-amber-400" role="alert">{error}</p>}
        {result && <ServiceResult key={result.id} {...props} source={result} />}
    </form>;
}
