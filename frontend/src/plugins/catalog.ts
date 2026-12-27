import { bundled, type PluginCatalog } from './runtime';
import { manifestPlugin } from './manifest';
import scratchpad from './scratchpad/manifest.json';
import certViewer from './cert-viewer/manifest.json';

function diagnostic(id: keyof typeof import('./diagnostics').diagnosticPages) {
    return bundled(async () => {
        const { diagnosticPages } = await import('./diagnostics');
        return { default: { pages: { [id]: diagnosticPages[id] } } };
    });
}

export const pluginCatalog: PluginCatalog = {
    ai: bundled(() => import('./ai')),
    companion: bundled(() => import('./companion')),
    'cert-viewer': manifestPlugin('editor-action', certViewer),
    'flow-timeline': diagnostic('flow-timeline'),
    'multi-log-viewer': diagnostic('multi-log-viewer'),
    'resource-diff': diagnostic('resource-diff'),
    'rbac-checker': diagnostic('rbac-checker'),
    'issue-detector': bundled(() => import('./issue-detector')),
    scratchpad: manifestPlugin('text-editor', scratchpad),
    'embedded-browser': diagnostic('embedded-browser'),
    'pod-files': bundled(() => import('./pod-files')),
    'ingress-forwarding': bundled(() => import('./ingress-forwarding')),
    prometheus: bundled(async () => ({ default: { metricBackends: ['prometheus'] } })),
    victoriametrics: bundled(async () => ({ default: { metricBackends: ['vmsingle', 'vmcluster'] } })),
    helm: bundled(() => import('./helm')),
};
