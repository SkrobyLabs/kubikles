import { lazy, Suspense } from 'react';
import { SparklesIcon } from '@heroicons/react/24/outline';
import Tooltip from '~/components/shared/Tooltip';
import { AIChatProvider, useAIChat } from '~/context/AIChatContext';
import type { Finding } from '~/hooks/useIssueDetector';
import { aiDefaults, aiSchema } from './config';
import type { PluginUI } from '../runtime';

const Section = lazy(() => import('./Settings'));
const AIPanel = lazy(() => import('~/components/layout/AIPanel'));

function Panel() {
    return <Suspense fallback={null}><AIPanel /></Suspense>;
}

function Footer() {
    const { isOpen, togglePanel, providerAvailable } = useAIChat();
    if (!providerAvailable) return null;
    return (
        <button type="button" onClick={togglePanel} title="AI Assistant" aria-label="AI Assistant" aria-pressed={isOpen}
            className={`flex h-7 w-7 items-center justify-center rounded transition-colors focus-visible:outline-primary ${
                isOpen ? 'text-purple-400 bg-purple-500/15' : 'text-gray-400 hover:text-purple-400 hover:bg-surface-hover'
            }`}>
            <SparklesIcon className="h-4 w-4" />
        </button>
    );
}

function FindingAction({ finding }: { finding: Finding }) {
    const { openAndSend, providerAvailable, isStreaming } = useAIChat();
    if (!providerAvailable) return null;

    function explainFinding(f: Finding) {
        const prompt = `Explain this Kubernetes issue and suggest how to fix it:

Rule: ${f.ruleName} (${f.ruleID})
Severity: ${f.severity}
Category: ${f.category}
Resource: ${f.resource.kind}/${f.resource.name}${f.resource.namespace ? ` in namespace ${f.resource.namespace}` : ''}

Issue: ${f.description}
${f.suggestedFix ? `\nSuggested fix: ${f.suggestedFix}` : ''}

Please explain:
1. Why this is a problem
2. What the potential impact is
3. Step-by-step instructions to fix it
4. How to prevent it in the future`;

        openAndSend(prompt);
    }

    return (
        <Tooltip content="Explain with AI">
            <button
                onClick={(e) => { e.stopPropagation(); explainFinding(finding); }}
                disabled={isStreaming}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] text-gray-400 hover:text-purple-300 bg-surface hover:bg-purple-900/20 border border-border hover:border-purple-800/50 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
                <SparklesIcon className="h-3 w-3" />
                Explain
            </button>
        </Tooltip>
    );
}

export default {
    Provider: AIChatProvider, Panel, Footer, FindingAction,
    settings: { defaults: aiDefaults, schema: aiSchema, Section },
} satisfies PluginUI;
