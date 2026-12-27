import { lazy, type ComponentType } from 'react';
import { useUI, type DiagnosticParams } from '~/context/UIContext';

// Only the selected page loads its implementation. A new shortcut to an
// already open page must reinitialize the form with that shortcut's inputs.
function withInputs(Page: ComponentType<DiagnosticParams>) {
    return function DiagnosticPage() {
        const { diagnosticTarget } = useUI();
        return <Page key={diagnosticTarget?.revision} {...diagnosticTarget?.params} />;
    };
}

export const diagnosticPages = {
    'embedded-browser': lazy(() => import('~/features/cluster/embeddedbrowser/EmbeddedBrowser')),
    'flow-timeline': withInputs(lazy(() => import('~/features/diagnostics/FlowTimeline'))),
    'multi-log-viewer': withInputs(lazy(() => import('~/features/diagnostics/MultiLogViewer'))),
    'resource-diff': withInputs(lazy(() => import('~/features/diagnostics/ResourceDiff'))),
    'rbac-checker': withInputs(lazy(() => import('~/features/diagnostics/RBACChecker'))),
};
