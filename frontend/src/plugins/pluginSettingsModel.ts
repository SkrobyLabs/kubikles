import type { PluginStatus } from './runtime';
import type { CatalogItem } from './usePluginManager';

const permissions: Record<string, { label: string; detail: string }> = {
    'metrics.discover': {
        label: 'Discover services',
        detail: 'Find metrics Services and operator resources in the current cluster. When off, a manually selected Service can still be queried.',
    },
    'metrics.query': {
        label: 'Query metrics',
        detail: 'Verify endpoints and read live and historical data through the Kubernetes Service proxy. Turning this off cancels queries and clears affected views.',
    },
    'ingress.forward.start': {
        label: 'Start forwarding',
        detail: 'Open local ports, start tunnels and update DNS or hosts entries. This can prompt for administrator approval. Stop and cleanup remain available when off.',
    },
    'pod.files.download': {
        label: 'Download files',
        detail: 'Save files and folder archives from a pod to this computer in the desktop app.',
    },
    'pod.files.write': {
        label: 'Change files',
        detail: 'Create folders and delete files or directories in the container. The desktop app can also upload local files and folders.',
    },
    'pod.files.helper': {
        label: 'Add a helper container',
        detail: 'If tools are missing, even browsing can add an ephemeral busybox:stable container for up to an hour. It shares the selected container’s volumes and has its own root filesystem.',
    },
    'storage.draft': {
        label: 'Save drafts',
        detail: 'Read and save this editor’s draft and language on this device. Turning this off opens a temporary draft.',
    },
    'clipboard.write': {
        label: 'Copy to clipboard',
        detail: 'Allow the Copy button to write the draft to the clipboard. Keyboard shortcuts still work without this permission.',
    },
    'browser.sendText': {
        label: 'Send text to browser pod',
        detail: 'Allow Send to Browser to transfer text to the browser pod. Turning this off clears unsent text.',
    },
    'timeline.logs': {
        label: 'Read pod error logs',
        detail: 'Include pod error logs in the timeline. With this off, the timeline shows events only.',
    },
    'workload.labels': {
        label: 'Read workload labels',
        detail: 'Allow Issue Detector to check the specified label during scans. Changing which rules can run clears the current results.',
    },
    'wasm.execute': {
        label: 'Run WebAssembly',
        detail: 'Allow this tool to run when you select Run. It receives only the text you submit, with no file, network or cluster access.',
    },
    'helm.releases.write': {
        label: 'Manage releases',
        detail: 'Upgrade, roll back, uninstall or force the status of releases. Inspection and previews stay available.',
    },
};

export function permissionInfo(key: string) {
    return Object.prototype.hasOwnProperty.call(permissions, key) ? permissions[key] : { label: key, detail: '' };
}

const disableEffects: Record<string, string> = {
    prometheus: 'Prometheus queries stop. Saved choices stay visible in Metrics → Settings.',
    victoriametrics: 'VictoriaMetrics queries stop. Saved Services and tenant choices are kept for reactivation.',
    ai: 'Chat, provider settings and AI actions disappear after restart.',
    companion: 'Pairing and the phone service stop after restart.',
    'cert-viewer': 'Certificate inspection disappears from open editors. Unsaved edits stay in place.',
    helm: 'Release and chart pages, pinned Helm tabs and confirmations close. Operations in progress can finish.',
    'pod-files': 'File actions disappear and open file tabs close, including pinned tabs. Transfers in progress can finish. Existing helper containers stay in the pod.',
    'ingress-forwarding': 'Stop forwards and finish cleanup first. The page and forwarding controls disappear. Saved profiles stay on this device and remain stopped when you re-enable the plugin.',
    'flow-timeline': 'The timeline and its shortcut in pod details disappear.',
    'multi-log-viewer': 'The combined log page closes. Individual pod log tabs stay open.',
    'resource-diff': 'Comparison actions disappear and the selected resource clears.',
    'rbac-checker': 'The checker and the shortcut beside a pod’s service account disappear.',
    'issue-detector': 'The current scan stops and results clear. Local rule files stay on disk.',
    scratchpad: 'The page closes. Saved drafts stay on this device. Temporary text is discarded.',
    'embedded-browser': 'The page is hidden. Stop any running session first. Re-enabling the plugin does not start a browser.',
};

export function disableEffect(id: string, local?: PluginStatus['local']) {
    if (local?.kind === 'wasm-tool') return 'The current run stops. The tool closes and discards its input and output.';
    if (local?.kind === 'text-editor') return disableEffects.scratchpad;
    if (local?.kind === 'issue-rule') return 'The rule stops running. Issue Detector clears the current scan and results.';
    return Object.prototype.hasOwnProperty.call(disableEffects, id) ? disableEffects[id] : '';
}

// These are searchable preferences, separate from the editable JSON schema.
export function matchesCatalog(item: CatalogItem, query: string) {
    const text = [
        item.id, item.name, item.summary, item.category, item.kind, 'Kubikles catalog',
        ...item.releases.map(v => 'v' + v.version + ' ' + v.notes + ' ' + v.revision + ' ' + v.file),
        ...(item.permissions ?? []).map(key => key + ' ' + permissionInfo(key).label),
    ].join(' ').toLowerCase();
    return query.trim().toLowerCase().split(/\s+/).every(word => text.includes(word));
}

export function releaseAction(version: string, installed?: string) {
    if (!installed) return 'Install plugin';
    return version.localeCompare(installed, 'en', { numeric: true }) > 0 ? 'Update plugin' : 'Roll back';
}

export function versionLabel(local: PluginStatus['local']) {
    if (!local?.version) return '';
    return local.download ? local.version : 'v' + local.version;
}

export function accessChanges(requested: string[], current?: PluginStatus) {
    const next = new Set(requested);
    const old = current?.permissions ?? {};
    const keys = new Set([...next, ...Object.keys(old)]);
    return [...keys].sort().map(key => ({
        key, ...permissionInfo(key),
        change: !current ? '' : !next.has(key) ? 'Removed' : !Object.prototype.hasOwnProperty.call(old, key) ? 'New'
            : old[key] ? 'Currently allowed' : 'Currently off',
    }));
}

export function matchingPlugins(plugins: PluginStatus[], query: string, catalog: CatalogItem[] = []) {
    const term = query.trim().toLowerCase();
    const matches = plugins.filter(plugin => {
        const { local } = plugin;
        const fields = [plugin.id, plugin.name, plugin.description, disableEffect(plugin.id, local)];
        if (local) fields.push('local', local.id, local.file, local.revision, local.kind, local.resource ?? '', local.field ?? '',
            local.message ?? '', local.suggestedFix ?? '', ...(local.languages ?? []));
        if (local?.sourceFile) fields.push(local.sourceFile);
        if (local?.version) fields.push(versionLabel(local), local.pinned ? 'pinned' : '');
        if (local?.download) fields.push('URL', local.download.url, local.download.repository ?? '', local.download.deliveryHost ?? '');
        else if (local?.version) fields.push('Kubikles catalog');
        if (local?.git) fields.push('git', local.git.repository, local.git.path, local.git.commit);
        for (const key of Object.keys(plugin.permissions ?? {})) {
            const { label, detail } = permissionInfo(key);
            fields.push(label, detail, key);
        }
        return fields.some(field => field.toLowerCase().includes(term));
    }).map(plugin => plugin.id);
    return [...new Set([...matches, ...catalog.filter(item => matchesCatalog(item, term)).map(item => item.id)])];
}

export function pluginState(plugin: PluginStatus) {
    const unavailable = plugin.enabled ? plugin.unavailableReason : undefined;
    const problem = plugin.uiError || unavailable;
    const active = plugin.active && !problem;
    const pending = plugin.live === false && !unavailable && plugin.enabled !== plugin.active;
    const status = plugin.uiError ? 'UI error' : unavailable ? 'Unavailable' : active ? 'Active' : 'Inactive';
    return { active, pending, status, problem };
}
