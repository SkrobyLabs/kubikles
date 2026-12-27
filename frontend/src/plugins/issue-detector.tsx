import { lazy } from 'react';
import { IssueDetectorProvider } from '~/context/IssueDetectorContext';
import { usePlugins } from './PluginHost';
import type { PluginUI } from './runtime';

const IssueDetector = lazy(() => import('~/features/diagnostics/IssueDetector'));

function DetectorPage({ isVisible }: { isVisible: boolean }) {
    // Drop retained scans only when the set of authorized rules changes.
    const { statuses } = usePlugins();
    const ruleSet = statuses.filter(p => p.active && p.local?.kind === 'issue-rule')
        .map(p => p.local?.revision).join(',');
    return (
        <IssueDetectorProvider key={ruleSet}>
            {isVisible && <IssueDetector />}
        </IssueDetectorProvider>
    );
}

export default {
    pages: { 'issue-detector': DetectorPage },
    keepPagesMounted: true,
} satisfies PluginUI;
