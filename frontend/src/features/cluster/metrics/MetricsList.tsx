import { useRef, useState } from 'react';
import { ArrowPathIcon, ChartBarIcon } from '@heroicons/react/24/outline';
import type { app, k8s } from 'wailsjs/go/models';
import {
    SelectMetricsSource, AddPortForwardConfig, StartPortForward,
    GetRandomAvailablePort, GetPortForwardConfigs, GetActivePortForwards,
} from 'wailsjs/go/app/App';
import { BrowserOpenURL } from 'wailsjs/runtime/runtime';
import { useConfig, useK8s } from '~/context';
import { usePluginPreferences, usePlugins } from '~/plugins/PluginHost';
import { useNodeMetrics } from '~/hooks/useNodeMetrics';
import { useMetricSources, metricSourceLabel } from '~/hooks/useMetricSources';
import SourceSelect, { sourceOptions } from '~/components/shared/SourceSelect';
import { checkedAt, ManualService, newService, ServiceResult } from './MetricService';
import './MetricsList.css';

type Endpoint = k8s.MetricEndpoint;

// Only the explicit browser action can create this saved port-forward.
async function openPrometheus(context: string, { namespace, service, port }: Endpoint) {
    const configs: app.PortForwardConfig[] = await GetPortForwardConfigs(context);
    let config = configs?.find(item => item.namespace === namespace && item.resourceName === service &&
        item.resourceType === 'service' && item.remotePort === port);
    if (!config) {
        config = await AddPortForwardConfig({
            context, namespace, resourceType: 'service', resourceName: service,
            localPort: await GetRandomAvailablePort(), remotePort: port,
            label: 'Prometheus UI (' + service + ')', favorite: false, https: false,
        });
    }
    if (!config?.id) throw new Error('Could not create a port-forward.');
    const active = await GetActivePortForwards();
    if (!active?.some((item: { config?: { id: string } }) => item.config?.id === config?.id)) {
        await StartPortForward(config.id);
    }
    BrowserOpenURL('http://localhost:' + config.localPort);
}

export default function MetricsList({ isVisible }: { isVisible: boolean }) {
    const { currentContext } = useK8s();
    return <MetricsSettings key={currentContext} isVisible={isVisible} context={currentContext} />;
}

function MetricsSettings({ context, isVisible }: { context: string; isVisible: boolean }) {
    const { openConfigEditor, getConfig, setConfig } = useConfig();
    const { active } = usePlugins();
    const prefs = usePluginPreferences();
    const providers = prefs.plugins.filter(plugin => ['prometheus', 'victoriametrics'].includes(plugin.id));
    const backends = active.filter(plugin => providers.some(p => p.id === plugin.id && p.permissions?.['metrics.query']))
        .flatMap(plugin => plugin.metricBackends ?? []);
    const { data, loading, error, history, historyError, refresh } = useMetricSources(isVisible);
    const live = useNodeMetrics(isVisible, !data?.clusterChanged, false);
    const [editing, setEditing] = useState<Endpoint>();
    const [working, setWorking] = useState(false);
    const [problem, setProblem] = useState('');
    const form = useRef<HTMLDivElement>(null);
    const preferred = getConfig('metrics.preferredSource') ?? 'auto';
    const busy = working || !!prefs.saving || loading;

    async function run(action: () => Promise<void>) {
        setWorking(true);
        setProblem('');
        try {
            await action();
        } catch (err) {
            setProblem(err instanceof Error ? err.message : String(err));
        } finally {
            setWorking(false);
        }
    }
    function select(purpose: string, sourceID: string) {
        if (!data || busy) return;
        void run(async () => {
            await SelectMetricsSource(context, data.generation, purpose, sourceID);
            setEditing(undefined);
            await refresh();
        });
    }
    function edit(endpoint: Endpoint) {
        setEditing(endpoint);
        setProblem('');
        requestAnimationFrame(() => form.current?.scrollIntoView({ block: 'nearest' }));
    }
    const manualLive = data?.sources.find(s => s.id === data.live.sourceID && data.live.manual);
    const selectedHistory = history ?? data?.sources.find(s => s.id === data.history.sourceID);
    const source = (endpoint?: Endpoint) => endpoint ? metricSourceLabel(endpoint) : undefined;
    const summary = (title: string, purpose: 'live' | 'history', value?: string, warning?: string, at?: number) => {
        const manual = data?.[purpose].manual;
        const mode = manual ? 'Selected' : purpose === 'live' && preferred !== 'auto' ? 'Default' : 'Auto';
        return <div className="metric-row">
            <div className="min-w-0 flex-1">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                    <strong>{title}</strong>
                    <span className="metric-badge">{mode}</span>
                    {!!at && <span className="text-xs text-gray-400">Checked at {checkedAt(at)}</span>}
                </div>
                <p className="break-words">{value || (!warning && (loading || live.loading) ? 'Checking…' : 'Unavailable')}</p>
                {warning && <p className="mt-1 text-xs text-amber-400">{warning}</p>}
            </div>
            {manual && !data?.managed && <button type="button" aria-label={'Use Auto for ' + title} disabled={busy}
                onClick={() => select(purpose, '')}>Use Auto</button>}
        </div>;
    };
    return <div className="metric-settings flex h-full flex-col bg-background text-sm text-text">
        <header className="workspace-page-head metric-row titlebar-drag">
            <div className="flex min-w-0 items-center gap-3">
                <ChartBarIcon className="h-6 w-6 shrink-0 text-primary" />
                <h1 className="shrink-0 text-lg font-semibold">Metrics settings</h1>
                <span className="truncate text-gray-400">{context}</span>
            </div>
            <button type="button" disabled={!context || busy} onClick={() => void run(async () => {
                setEditing(undefined);
                await refresh(true);
            })}><ArrowPathIcon className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')} />Rescan</button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-5xl space-y-5 p-5">
                {!context && <p>Select a Kubernetes context to inspect its metrics sources.</p>}
                {(error || problem || prefs.error?.message) && <div role="alert" className="break-words text-amber-400">{error || problem || prefs.error?.message}</div>}
                {data?.managed && <p className="text-gray-400">Metrics sources and plugin permissions are managed on the server.</p>}
                {data?.discoveryError && <div className="space-y-2 rounded border border-amber-500/40 bg-amber-500/5 p-3">
                    <p role="alert" className="break-words text-amber-400">{data.discoveryError}</p>
                    {data.clusterChanged && !data.managed && <button disabled={busy} onClick={() => select('confirm-cluster', '')}>
                        Confirm new cluster and clear previous selections
                    </button>}
                </div>}
                {context && !data?.clusterChanged && <>
                    <section aria-label="Current selections" className="metric-summary divide-y divide-border rounded-lg border border-border bg-surface">
                        {summary('Live CPU and memory', 'live', live.sourceLabel || source(manualLive?.endpoint),
                            live.error || (data?.live.manual ? data.live.problem : undefined), manualLive?.check.verifiedAt)}
                        {summary('History', 'history', source(selectedHistory?.endpoint), historyError, selectedHistory?.check.verifiedAt)}
                    </section>
                    <section aria-label="Metrics sources">
                        <div className="metric-row mb-3">
                            <h2 className="text-base font-medium">Metrics sources</h2>
                            {data && !editing && !data.managed && backends.length > 0 &&
                                <button disabled={busy} onClick={() => edit(newService(backends[0]))}>Enter Service manually</button>}
                        </div>
                        {data && editing && !data.managed && backends.some(b => b === editing.backend) && <div ref={form}>
                            <ManualService key={JSON.stringify([data.generation, editing])} initial={editing} data={data} busy={busy}
                                select={select} backends={backends} close={() => setEditing(undefined)} />
                        </div>}
                        <div className="divide-y divide-border rounded-lg border border-border bg-surface">
                            {loading && <p role="status" className="p-4 text-gray-400">Checking Service access and sample freshness…</p>}
                            {data && data.sources.length === 0 && <p className="p-4 text-gray-400">No matching Services found. Review discovery permissions or enter a Service manually.</p>}
                            {data?.sources.map(item => <ServiceResult key={JSON.stringify([data.context, data.generation, item.id, item.check.verifiedAt])} source={item} data={data}
                                busy={busy} select={select} edit={backends.some(b => b === item.endpoint.backend) ? edit : undefined}
                                openUI={endpoint => void run(() => openPrometheus(context, endpoint))} />)}
                        </div>
                    </section>
                    <section aria-label="Provider permissions" className="space-y-3">
                        <div className="metric-row">
                            <h2 className="text-base font-medium">Provider permissions</h2>
                            <button onClick={() => openConfigEditor({ section: 'plugins' })}>Manage plugins</button>
                        </div>
                        {providers.map(plugin => {
                            const discover = plugin.permissions?.['metrics.discover'];
                            const query = plugin.permissions?.['metrics.query'];
                            const canEnable = !discover && plugin.active && query && !plugin.readOnlyReason && !data?.managed;
                            return <div className="metric-row" key={plugin.id}>
                                <div className="min-w-0 flex-1">
                                    <strong>{plugin.name}</strong>
                                    <p className="text-xs text-gray-400">{!plugin.active ? 'Plugin disabled' :
                                        'Discover Services ' + (discover ? 'on' : 'off') + ' · Query metrics ' + (query ? 'on' : 'off')}</p>
                                    {canEnable && <p className="mt-1 max-w-lg text-xs text-gray-400">
                                        Allow this plugin to look for matching Services and operator resources across namespaces in your contexts.
                                    </p>}
                                </div>
                                {canEnable && <button disabled={busy} onClick={() => void run(async () => {
                                    await prefs.change(plugin, 'metrics.discover');
                                    await refresh();
                                })}>Enable {plugin.name} discovery</button>}
                            </div>;
                        })}
                    </section>
                    {!data?.managed && <details className="pb-4">
                        <summary>Default live source</summary>
                        <div className="metric-row mt-3">
                            <p className="min-w-0 flex-1 text-xs text-gray-400">
                                Applies across contexts without a live selection. Auto tries the Kubernetes Metrics API first,
                                then a verified source with fresh CPU and memory samples.
                            </p>
                            <SourceSelect value={preferred} options={sourceOptions} onChange={(value: string) => setConfig('metrics.preferredSource', value)} />
                        </div>
                    </details>}
                </>}
            </div>
        </div>
    </div>;
}
