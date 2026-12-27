import { QuotaInspector } from './inspection/PolicyPanels';
import React from 'react';
import { PencilSquareIcon, ShareIcon, AdjustmentsHorizontalIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, LabelsDisplay, AnnotationsDisplay, CopyableLabel } from './DetailComponents';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';

export default function ResourceQuotaDetails({ resourceQuota, tabContext = '' }: any) {
    const { currentContext } = useK8s();
    const { openTab, closeTab } = useUI();

    const metadata = resourceQuota?.metadata || {};
    const spec = resourceQuota?.spec || {};
    const status = resourceQuota?.status || {};

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;
    const name = metadata.name;
    const namespace = metadata.namespace;

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-resourcequota-${namespace}/${name}`;
        openTab({
            id: tabId,
            resourceMeta: { kind: 'ResourceQuota', name, namespace },
            context: resourceContext,
            title: `${name}`,
            icon: AdjustmentsHorizontalIcon,
            actionLabel: 'Edit',
            content: (
                <YamlEditor
                    resourceType="resourcequota"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-resourcequota-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'ResourceQuota', name, namespace },
            context: resourceContext,
            title: `${name}`,
            icon: AdjustmentsHorizontalIcon,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="resourcequota"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                />
            )
        });
    };

    const scopes = spec.scopes || [];
    const scopeSelector = spec.scopeSelector;

    return (
        <div className="object-details flex flex-col h-full bg-background">
            {/* Header Bar */}
            <div className="object-heading">
                <div className="object-heading-content">
                    <ObjectTitle kind="ResourceQuota" name={name} namespace={namespace} />
                    {/* Action Icons */}
                    <div className="object-actions">
                        <button
                            onClick={handleEditYaml}
                            className={`p-1.5 rounded transition-colors ${isStale ? 'text-gray-600 cursor-not-allowed' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                            title="Edit YAML"
                            disabled={isStale}
                        >
                            <PencilSquareIcon className="w-4 h-4" />
                        </button>
                        <button
                            onClick={handleShowDependencies}
                            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            title="Dependencies"
                        >
                            <ShareIcon className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Content Area */}
            <div className="min-h-0 flex-1 overflow-auto p-4">
                <QuotaInspector quota={resourceQuota} stale={!!isStale} />
                {/* Scopes */}
                {scopes.length > 0 && (
                    <DetailSection title="Scopes">
                        <div className="flex flex-wrap gap-2">
                            {scopes.map((scope: any) => (
                                <span
                                    key={scope}
                                    className="inline-flex items-center px-2 py-1 rounded text-xs bg-blue-900/50 text-blue-300"
                                >
                                    {scope}
                                </span>
                            ))}
                        </div>
                    </DetailSection>
                )}

                {/* Scope Selector */}
                {scopeSelector && (
                    <DetailSection title="Scope Selector">
                        <div className="bg-background-dark rounded border border-border p-3">
                            <pre className="text-xs text-gray-300 overflow-auto">
                                {JSON.stringify(scopeSelector, null, 2)}
                            </pre>
                        </div>
                    </DetailSection>
                )}

                {/* Details */}
                <DetailSection title="Details">
                    <DetailRow label="Name" value={name} />
                    <DetailRow label="Namespace" value={namespace} />
                    <DetailRow label="Resources" value={Object.keys({ ...spec.hard, ...status.hard }).length} />
                    <DetailRow label="Created">
                        <span title={metadata.creationTimestamp}>
                            {formatAge(metadata.creationTimestamp)} ago
                        </span>
                    </DetailRow>
                    <DetailRow label="UID">
                        <CopyableLabel value={metadata.uid?.substring(0, 8) + '...'} copyValue={metadata.uid} />
                    </DetailRow>
                </DetailSection>

                {/* Labels */}
                <DetailSection title="Labels">
                    <LabelsDisplay labels={metadata.labels} />
                </DetailSection>

                {/* Annotations */}
                <DetailSection title="Annotations">
                    <AnnotationsDisplay annotations={metadata.annotations} />
                </DetailSection>
            </div>
        </div>
    );
}
