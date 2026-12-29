import { type Page } from '@playwright/test';
import releaseIndex from '../../../examples/plugins/catalog.json' with { type: 'json' };

// Option-Tab includes buttons in macOS WebKit with default keyboard settings.
export function nextControl(page: Page, browserName: string) {
    return page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
}

// The bridge simulates the original three tools and two releases. Additional
// shipped versions are exercised by the host's catalog validation tests.
export const catalog = releaseIndex
    .filter(item => ['local:usr-team-001', 'local:incident-notes', 'local:resource-name'].includes(item.id))
    .map(item => ({ ...item, releases: item.releases.filter(r => ['1.1.0', '1.0.0'].includes(r.version))
        .sort((a, b) => b.version.localeCompare(a.version)) }));

// Exercise the real React app and lazy chunks without a cluster or native webview.
export async function launch(page: Page, view: string, mode: 'desktop' | 'managed' | 'delayed' | 'incompatible' = 'desktop', fixtures: Record<string, unknown> = {}) {
    await page.addInitScript(({ initial, mode, catalog, fixtures }) => {
        localStorage.setItem('kubikles_active_view', initial);
        localStorage.setItem('kubikles.scratchpad.content', 'saved-draft');
        const plugins: Array<{
            id: string; name: string; description: string; live: boolean; apiVersion: number; active: boolean;
            enabled: boolean; readOnlyReason: string; unavailableReason?: string; permissions?: Record<string, boolean | undefined>;
            local?: { revision: string; version?: string; pinned?: boolean; download?: { url: string } };
        }> = [
            { id: 'helm', name: 'Helm', permissions: { 'helm.releases.write': true } },
            { id: 'pod-files', name: 'Pod Files', permissions: { 'pod.files.write': true, 'pod.files.download': true, 'pod.files.helper': true } },
            { id: 'ingress-forwarding', name: 'Ingress Forwarding', permissions: { 'ingress.forward.start': true } },
            { id: 'prometheus', name: 'Prometheus', permissions: { 'metrics.discover': true, 'metrics.query': true } },
            { id: 'victoriametrics', name: 'VictoriaMetrics', permissions: { 'metrics.discover': false, 'metrics.query': true } },
            { id: 'flow-timeline', name: 'Flow Timeline', permissions: { 'timeline.logs': true } },
            { id: 'multi-log-viewer', name: 'Multi-Pod Logs' },
            { id: 'resource-diff', name: 'Resource Diff' },
            { id: 'rbac-checker', name: 'RBAC Checker' },
            { id: 'issue-detector', name: 'Issue Detector' },
            { id: 'scratchpad', name: 'Scratch Pad', permissions: { 'storage.draft': true, 'clipboard.write': true } },
            { id: 'embedded-browser', name: 'Embedded Browser', permissions: { 'browser.sendText': true } },
            { id: 'cert-viewer', name: 'Certificate Viewer' },
            { id: 'ai', name: 'AI Assistant' },
            { id: 'companion', name: 'Companion' },
        ].map(p => ({
            ...p, description: '', live: !['ai', 'companion'].includes(p.id),
            apiVersion: mode === 'incompatible' && p.id === 'flow-timeline' ? 2 : 1,
            active: p.id !== 'ai' || !!fixtures.CheckAIProvider, enabled: p.id !== 'ai' || !!fixtures.CheckAIProvider,
            readOnlyReason: mode === 'managed' ? 'Managed on the server' : '',
        }));
        let browser = { status: 'stopped', podName: '', namespace: '', localPort: 0, error: '' };
        let stopAttempts = 0;
        const profile = {
            id: 'dev-01', label: 'Dev', context: 'example', domains: ['dev.example.com'],
            active: false, status: 'stopped', cleanupPending: false,
            controller: { namespace: 'default', name: 'gateway', type: 'nginx', httpPort: 80, httpsPort: 443 },
        };
        const files = { uploads: [] as string[][], downloads: [] as string[][], lists: [] as string[][],
            deletes: [] as string[][], finishDelete: undefined as undefined | (() => void),
            drop: undefined as undefined | ((x: number, y: number, paths: string[]) => Promise<void>),
            helpers: new Set<(payload: any) => void>(),
            progress: new Set<(payload: any) => void>() };
        const forwarding = { profile, listeners: new Set<unknown>(), starts: 0 };
        Object.assign(window, { podFiles: files, forwarding });
        const notes = {
            id: 'local:incident-notes', name: 'Incident Notes', description: 'An editor in Diagnostics.',
            live: true, apiVersion: 1, active: false, enabled: false, readOnlyReason: '',
            permissions: { 'storage.draft': false },
            local: { id: 'incident-notes', kind: 'text-editor', file: 'local-incident-notes.json',
                revision: 'a'.repeat(64), languages: ['yaml', 'plaintext'] },
        };
        const ownership = {
            ...notes, id: 'local:usr-team-001', name: 'Deployment without an owning team', description: 'Find missing teams.',
            permissions: { 'workload.labels': false },
            local: { id: 'USR-TEAM-001', kind: 'issue-rule', file: 'local-usr-team-001.yaml', revision: 'b'.repeat(64),
                resource: 'deployments', field: '.metadata.labels.team', severity: 'warning', message: 'Missing team' },
        };
        const executable = {
            ...notes, id: 'local:resource-name', name: 'Resource Name', description: 'Turn a title into a name.',
            permissions: { 'wasm.execute': false },
            local: { id: 'resource-name', kind: 'wasm-tool', file: 'local-resource-name.wasm', revision: 'c'.repeat(64) },
        };
        const git = { repository: 'toolbox', path: 'tools/name.wasm', commit: 'b'.repeat(40) };
        function release(id: string, version: string, revision: string): typeof plugins[number] {
            if (saved && saved.id === id && saved.local?.version === version) return structuredClone(saved);
            const item = catalog.find(p => p.id === id)!;
            const selected = item.releases.find(r => r.version === version)!;
            const current = plugins.find(p => p.id === id)?.local;
            if ((current?.revision ?? '') !== revision || current?.pinned) throw new Error('Reopen the catalog.');
            const base = [ownership, notes, executable].find(p => p.id === id)!;
            const permissions = id === notes.id && version === '1.1.0'
                ? { ...notes.permissions, 'clipboard.write': false } : base.permissions;
            return structuredClone({ ...base, name: item.name, permissions, local: { ...base.local,
                version, revision: selected.revision, sourceFile: selected.file, previousVersion: current?.version } });
        }
        function snapshot() {
            const rule = plugins.find(p => p.id === ownership.id);
            if (rule) {
                rule.active = rule.enabled && !!rule.permissions?.['workload.labels'];
                rule.unavailableReason = rule.enabled && !rule.active ? 'Allow label access to include this rule in scans.' : '';
            }
            const tool = plugins.find(p => p.id === executable.id);
            if (tool) {
                tool.active = tool.enabled && !!tool.permissions?.['wasm.execute'];
                tool.unavailableReason = tool.enabled && !tool.active ? 'Allow Run WebAssembly to use this tool.' : '';
            }
            return structuredClone(plugins);
        }
        let selected = '';
        let pending: typeof plugins[number] | undefined;
        let saved: typeof plugins[number] | undefined;
        function download(file: string, update = false) {
            const base = file.endsWith('.wasm') ? executable : notes;
            const info = catalog.find(p => p.id === base.id)!.releases[update ? 0 : 1];
            const tag = 'v' + info.version;
            const repository = 'example/tools';
            const direct = file.startsWith('https://');
            const source = direct ? { url: file, deliveryHost: 'plugins.example' }
                : { url: 'https://github.com/' + repository + '/releases/tag/' + tag,
                    deliveryHost: 'assets.example', repository, tag, digestVerified: true };
            const current = plugins.find(p => p.id === base.id)?.local;
            const local = { ...base.local, revision: info.revision, download: source,
                version: direct ? 'SHA ' + info.revision.slice(0, 12) : tag, previousVersion: current?.version,
                sourceFile: direct ? 'notes.json' : file };
            const permissions = update ? { ...notes.permissions, 'clipboard.write': false } : base.permissions;
            pending = structuredClone({ ...base, permissions, local });
            return { plugin: structuredClone(pending), token: 'download-' + local.version, currentRevision: current?.revision };
        }
        type Endpoint = { backend: string; service: string; namespace: string; port: number; tenant?: string };
        let generation = 1;
        let tested: Endpoint | undefined;
        let selectedMetrics: Endpoint | undefined;
        const metricCalls = { tests: [] as Endpoint[], selections: [] as string[] };
        const metricListeners = new Set<(name: string) => void>();
        Object.assign(window, { metricCalls });
        const metricSource = (endpoint: Endpoint, id: string) => ({
            id, endpoint, evidence: 'Service name or labels',
            prefix: endpoint.tenant ? '/select/' + endpoint.tenant + '/prometheus' : '',
            check: endpoint.backend === 'vmcluster' && !endpoint.tenant ? { problem: 'tenant required' } :
                { instant: true, range: true, cpu: true, memory: true, verifiedAt: Date.now(), sampleAt: Date.now() - 13000 },
        });
        function sources() {
            const vm = plugins.find(p => p.id === 'victoriametrics')!;
            const sources = [metricSource({ namespace: 'ops', service: 'prometheus', port: 9090, backend: 'prometheus' }, 'prom')];
            if (vm.permissions?.['metrics.discover']) {
                sources.push(metricSource({ namespace: 'ops', service: 'vmselect-demo', port: 8481, backend: 'vmcluster' }, 'select'));
            }
            if (selectedMetrics) sources.push(metricSource(selectedMetrics, 'pinned'));
            return { context: 'example', generation, managed: mode === 'managed', sources,
                live: { sourceID: 'prom', manual: false }, history: { sourceID: selectedMetrics ? 'pinned' : 'prom', manual: !!selectedMetrics } };
        }
        let problems: string[] = [];
        const credentialStatus = new Map<string, string>([['anthropic', 'env'], ['openai', 'configured']]);
        const app: Record<string, (...args: any[]) => unknown> = {
            GetAPIKeyStatus: vendor => credentialStatus.get(vendor) ?? 'not_set',
            SetAPIKey: vendor => { credentialStatus.set(vendor, 'configured'); },
            ClearAPIKey: vendor => { credentialStatus.delete(vendor); },
            GetPlugins: () => structuredClone(plugins),
            GetLocalPluginManager: () => ({ folder: '/example/Kubikles/plugins', problems, readOnlyReason: '', catalog: catalog.filter(item =>
                !plugins.find(p => p.id === item.id)?.local?.download).map(item => {
                const base = [ownership, notes, executable].find(p => p.id === item.id)!;
                const permissions = Object.keys(base.permissions);
                if (base === notes) permissions.push('clipboard.write');
                const version = plugins.find(p => p.id === item.id)?.local?.version;
                const latest = item.releases[0].version;
                return { ...item, kind: base.local.kind, permissions, latest,
                    updateVersion: version && version !== latest ? latest : undefined };
            }) }),
            PreviewLocalPluginFromURL: address => {
                if (address === 'https://github.com/example/tools') {
                    return { token: 'files', repository: 'example/tools', tag: 'v1.0.0',
                        assets: [{ name: 'notes.json', size: 191 }, { name: 'name.wasm', size: 432 }] };
                }
                if (address === 'https://plugins.example/notes.json') return download(address);
                throw new Error('Use a public HTTPS link to a plugin or GitHub release.');
            },
            PreviewLocalPluginURLAsset: (token, file) => {
                if (token !== 'files' || !['notes.json', 'name.wasm'].includes(file)) throw new Error('Invalid asset');
                return download(file);
            },
            CheckLocalPluginURLUpdate: (id, revision) => {
                const current = plugins.find(p => p.id === id)?.local;
                if (!current?.download || current.revision !== revision || current.pinned) throw new Error('Invalid update');
                return current.version === 'v1.0.0' ? download('notes.json', true) : null;
            },
            InstallLocalPluginFromURL: token => {
                if (!pending || token !== 'download-' + pending.local?.version) throw new Error('Invalid review');
                const index = plugins.findIndex(p => p.id === pending!.id);
                if (index === -1) plugins.push(pending);
                else {
                    const current = plugins[index];
                    saved = { ...current, enabled: false, active: false, permissions: { 'storage.draft': false } };
                    plugins[index] = pending;
                }
                pending = undefined;
                return snapshot();
            },
            PreviewLocalPluginRelease: release,
            ApplyLocalPluginRelease: (id, version, expected, revision) => {
                const next = release(id, version, revision);
                if (next.local?.revision !== expected) throw new Error('Checksum mismatch');
                const index = plugins.findIndex(p => p.id === id);
                if (index === -1) plugins.push(next);
                else plugins[index] = next;
                return snapshot();
            },
            SetLocalPluginPinned: (id, revision, pinned) => {
                const local = plugins.find(p => p.id === id)?.local;
                if (!local?.version || local.revision !== revision) throw new Error('Version mismatch');
                local.pinned = pinned;
                return snapshot();
            },
            PreviewLocalPlugin: (name, content) => {
                selected = content;
                if (name.endsWith('.wasm') && atob(content).startsWith('\0asm')) return structuredClone(executable);
                if (name === 'team-ownership.yaml' && content.includes('.metadata.labels.team')) return structuredClone(ownership);
                if (name.endsWith('.json') && content.includes('incident-notes')) return structuredClone(notes);
                throw new Error('Unsupported file');
            },
            InstallLocalPlugin: (name, content) => {
                if (!selected || selected !== content) throw new Error('Preview mismatch');
                plugins.push(structuredClone(name === 'team-ownership.yaml' ? ownership : name.endsWith('.wasm') ? executable : notes));
                return snapshot();
            },
            PreviewLocalPluginFromGit: () => ({
                plugin: { ...executable, local: { ...executable.local, git } }, token: 'reviewed-commit',
            }),
            InstallLocalPluginFromGit: token => {
                if (token !== 'reviewed-commit') throw new Error('Preview mismatch');
                plugins.push(structuredClone({ ...executable, local: { ...executable.local, git } }));
                return snapshot();
            },
            RunLocalPlugin: (id, revision, input) => {
                if (id !== executable.id || revision !== executable.local.revision ||
                    !plugins.find(p => p.id === id)?.active || !['Hello World', ''].includes(input)) throw new Error('Invalid run');
                return input ? 'hello-world' : '';
            },
            PreviewLocalPluginRescan: () => ({
                fingerprint: 'reviewed-plugin-folder', folder: '/example/Kubikles/plugins',
                before: structuredClone(plugins.filter(p => p.local)),
                after: structuredClone(plugins.filter(p => p.local)),
                problems: ['other.yaml — invalid rule'],
            }),
            ApplyLocalPluginRescan: fingerprint => {
                if (fingerprint !== 'reviewed-plugin-folder') throw new Error('Unexpected rescan');
                problems = ['other.yaml — invalid rule'];
                return structuredClone(plugins);
            },
            RescanLocalPlugins: () => {
                problems = ['other.yaml — invalid rule'];
                return structuredClone(plugins);
            },
            RemoveLocalPlugin: (id, revision) => {
                if (revision !== plugins.find(p => p.id === id)?.local?.revision) throw new Error('Incorrect file');
                plugins.splice(plugins.findIndex(p => p.id === id), 1);
                return structuredClone(plugins);
            },
            SetPluginEnabled: (id, enabled) => {
                const plugin = plugins.find(p => p.id === id)!;
                if (id === 'ingress-forwarding' && !enabled && (profile.active || profile.cleanupPending)) {
                    throw new Error('Stop ingress forwards and finish cleanup in Network → Ingress Forwards before disabling this plugin.');
                }
                if (id === 'embedded-browser' && !enabled && browser.status !== 'stopped') {
                    throw new Error('Stop the browser in Diagnostics → Embedded Browser before disabling this plugin.');
                }
                plugin.enabled = enabled;
                if (plugin.live) plugin.active = enabled;
                if (mode === 'delayed') {
                    return new Promise(resolve => {
                        Object.assign(window, { finishSave: () => resolve(structuredClone(plugins)) });
                    });
                }
                return snapshot();
            },
            SetPluginPermission: (id, permission, allowed) => {
                const plugin = plugins.find(p => p.id === id)!;
                Object.assign(plugin.permissions!, { [permission]: allowed });
                return snapshot();
            },
            ListPods: () => ['example-pod', 'second-pod'].map(name => ({
                metadata: { name, namespace: 'default', uid: name },
                spec: { serviceAccountName: 'example-account', containers: [{ name: 'app' }] },
                status: { phase: 'Running' },
            })),
            ListPodFiles: ({ namespace, pod, container }, path) => {
                files.lists.push([namespace, pod, container, path]);
                const meta = { size: 42, owner: 'app', group: 'app', permissions: 'rw-r--r--', modTime: '2026-01-02' };
                return [
                    { ...meta, name: 'logs', isDir: true },
                    { ...meta, name: 'info.txt', isDir: false },
                ];
            },
            UploadFileToPod: ({ namespace, pod, container }, local, path) => { files.uploads.push([namespace, pod, container, local, path]); },
            DownloadPodFile: ({ namespace, pod, container }, path) => { files.downloads.push([namespace, pod, container, path]); },
            DeletePodFile: ({ namespace, pod, container }, path) => {
                files.deletes.push([namespace, pod, container, path]);
                return new Promise<void>(resolve => { files.finishDelete = resolve; });
            },
            ListIngresses: () => [{ metadata: { name: 'public-api', uid: 'api', namespace: 'default' },
                spec: { rules: [{ host: 'api.dev.example.com' }] } }],
            GetIngressForwardCapabilities: () => ({ supported: true, reason: '' }),
            ListIngressForwardProfiles: () => [structuredClone(profile)],
            GetIngressForwardState: () => ({ active: false, status: 'stopped' }),
            StartIngressForwardProfile: id => {
                if (id !== profile.id) throw new Error('Wrong profile');
                forwarding.starts++;
                Object.assign(profile, { active: true, status: 'running' });
            },
            StopIngressForwardProfile: id => {
                if (id !== profile.id) throw new Error('Wrong profile');
                if (!profile.cleanupPending) {
                    Object.assign(profile, { status: 'error', cleanupPending: true, error: 'DNS cleanup required' });
                    throw new Error('DNS cleanup required');
                }
                Object.assign(profile, { active: false, status: 'stopped', cleanupPending: false, error: '' });
            },
            GetMultiPodLogs: (namespace, labels) => {
                if (namespace !== 'default' || labels.app !== 'example') throw new Error('Wrong selector');
                return [{ podName: 'example-pod', container: 'app', message: 'Combined log output', timestamp: new Date().toISOString() }];
            },
            ListResourceNamesForContext: () => [{ name: 'example-pod' }, { name: 'second-pod' }],
            DiffResources: (from, ns, kind, name, to, otherNS, otherKind, otherName) => {
                if (from !== 'example' || to !== from || ns !== 'default' || otherNS !== ns ||
                    kind !== 'pod' || otherKind !== kind || name !== 'example-pod' || otherName !== 'second-pod') {
                    throw new Error('Unexpected comparison');
                }
                return { sourceExists: true, targetExists: true, hasChanges: false, changes: [], unifiedDiff: '' };
            },
            CheckRBACAccess: (kind, name, namespace, verb, resource) => ({
                allowed: kind === 'ServiceAccount' && name === 'example-account' && namespace === 'default' &&
                    verb === 'get' && resource === 'pods',
            }),
            GetFlowTimeline: (kind, namespace, name, _duration, logs) => {
                if (kind !== 'pod' || namespace !== 'default' || name !== 'example-pod') throw new Error('Wrong pod');
                return [
                    { entryType: 'event', message: logs ? 'Pod started' : 'Events only', severity: 'info' },
                    ...(logs ? [{ entryType: 'log', message: 'Pod error log', severity: 'error' }] : []),
                ];
            },
            RunIssueScan: () => ({ findings: [], rulesRun: 42, durationMs: 100, resourcesFetched: {} }),
            GetEmbeddedBrowserStatus: () => structuredClone(browser),
            StartEmbeddedBrowser: namespace => {
                browser = { status: 'running', namespace, podName: 'kubikles-browser-example', localPort: 52199, error: '' };
                return structuredClone(browser);
            },
            StopEmbeddedBrowser: () => {
                if (++stopAttempts === 1) {
                    browser = { ...browser, status: 'error', error: 'Could not remove the browser pod' };
                    throw new Error(browser.error);
                }
                browser = { status: 'stopped', podName: '', namespace: '', localPort: 0, error: '' };
            },
            GetViewsInfo: () => ({ enabled: false, types: [] }),
            ListConfigMaps: () => [{ metadata: { name: 'test-map', namespace: 'default', uid: '1' }, data: {} }],
            GetConfigMapYaml: () => JSON.stringify({ metadata: { name: 'test-map', namespace: 'default', uid: '1', resourceVersion: '40' }, data: { chain: '' } }),
            GetConfigMapData: () => [{ key: 'chain', value: '' }],
            GetAllCertificateInfo: text => {
                if (!/^-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----$/.test(text)) {
                    throw new Error('Unexpected editor data');
                }
                return [{ daysUntilExpiry: 30 }];
            },
            GetK8sInitError: () => '',
            GetLivePodMetrics: () => ({ available: true, metrics: [], source: 'k8s' }),
            GetLiveNodeMetrics: () => ({ available: true, metrics: [], source: 'k8s', sourceLabel: 'Kubernetes Metrics API' }),
            GetMetricsSources: sources,
            RescanMetricsSources: () => {
                generation++;
                metricListeners.forEach(callback => callback('example'));
                return sources();
            },
            TestMetricsService: (ctx, gen, endpoint: Endpoint) => {
                if (ctx !== 'example' || gen !== generation) throw new Error('Stale metrics request');
                tested = endpoint;
                metricCalls.tests.push(endpoint);
                const source = metricSource(endpoint, 'verified');
                return { ...source, check: { ...source.check, coverageAt: Date.now(),
                    cpuHistory: '0'.repeat(16) + '1'.repeat(15), memoryHistory: '0'.repeat(29) + '01' } };
            },
            SelectMetricsSource: (ctx, gen, purpose, id) => {
                if (ctx !== 'example' || gen !== generation || purpose !== 'history' || (id && id !== 'verified')) {
                    throw new Error('Unexpected selection');
                }
                selectedMetrics = id ? tested : undefined;
                metricCalls.selections.push(id);
                generation++;
                metricListeners.forEach(callback => callback('example'));
            },
            GetCurrentContext: () => 'example',
            ListContexts: () => ['example'],
            ListNamespacesForContext: () => [{ metadata: { name: 'default' } }],
            ListHelmReleases: () => [{ name: 'test-release', namespace: 'default', revision: 2, status: 'deployed', chart: 'test' }],
        };
        for (const [method, value] of Object.entries(fixtures)) {
            app[method] = (...args: any[]) => {
                if (value && typeof value === 'object' && '__responses' in value && Array.isArray(value.__responses)) {
                    const target = window as any;
                    const calls = (target.fixtureCalls ??= {});
                    (calls[method] ??= []).push(args);
                    const response = value.__responses[Math.min(value.__responses.length, calls[method].length) - 1];
                    if (response?.__fail) throw new Error(String(response.__fail));
                    return structuredClone(response);
                }
                if (method === 'GetPodLogs') {
                    const target = window as any;
                    (target.logReads ??= []).push(args);
                    if (value && typeof value === 'object' && '__previous' in value)
                        return args[4] ? value.__previous : (value as any).__current;
                }
                if (value && typeof value === 'object' && '__fail' in value) throw new Error(String(value.__fail));
                return structuredClone(value);
            };
        }
        const App = new Proxy(app, {
            get: (obj, method: string) => async (...args: any[]) =>
                obj[method] ? obj[method](...args) : method.startsWith('List') ? [] : undefined,
        });
        const issueListeners = new Set<unknown>();
        const signals = new Map<string, Set<(payload: unknown, ...rest: unknown[]) => void>>();
        (window as any).emitFixture = (event: string, payload: unknown, ...rest: unknown[]) => signals.get(event)?.forEach(listener => listener(payload, ...rest));
        const clipboard = { async SetText() {}, async Text() { return ''; } };
        const runtime = {
            System: { Environment: async () => ({ OS: fixtures.__platform || 'darwin' }) },
            Window: { ToggleMaximise() {} },
            Browser: { OpenURL() {} },
            Events: { OnMultiple(event: string, dispatch: (event: { data: unknown[] }) => void) {
                const callback = (...data: unknown[]) => dispatch({ data });
                if (event === 'kubikles:files-dropped') {
                    files.drop = async (...args) => callback(...args);
                    return () => { files.drop = undefined; };
                }
                if (['watcher-status', 'watcher-error', 'terminal:output', 'ai:response', 'debug:log', 'theme:changed'].includes(event)) {
                    if (!signals.has(event)) signals.set(event, new Set());
                    const set = signals.get(event)!;
                    const fn = callback as (payload: unknown) => void;
                    set.add(fn);
                    return () => set.delete(fn);
                }
                if (event === 'metrics-sources-changed') {
                    const listener = callback as (name: string) => void;
                    metricListeners.add(listener);
                    return () => metricListeners.delete(listener);
                }
                if (event === 'file:progress' || event === 'file:helper') {
                    const listeners = event === 'file:helper' ? files.helpers : files.progress;
                    const fn = callback as (payload: any) => void;
                    listeners.add(fn);
                    return () => listeners.delete(fn);
                }
                if (event === 'ingress-forward-profiles-changed' || event === 'ingress-forward-event') {
                    forwarding.listeners.add(callback);
                    return () => forwarding.listeners.delete(callback);
                }
                if (event === 'issuedetector:progress') issueListeners.add(callback);
                return () => issueListeners.delete(callback);
            }, Off() {} },
        };
        Object.assign(window, { kubikles: { app: App, clipboard, runtime: mode === 'managed' ? undefined : runtime }, issueListeners });
    }, { initial: view, mode, catalog, fixtures });
    await page.goto('/');
}
