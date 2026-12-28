import PolicyPeers from './inspection/PolicyPeers';
import { selectorSummary } from './inspection/policy';
import React from 'react';
import { PencilSquareIcon, ShareIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, LabelsDisplay, AnnotationsDisplay, CopyableLabel } from './DetailComponents';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';

export default function NetworkPolicyDetails({ networkPolicy, tabContext = '' }: { networkPolicy: any; tabContext?: string }) {
    const { currentContext } = useK8s();
    const { openTab, closeTab } = useUI();

    const metadata = networkPolicy?.metadata || {};
    const spec = networkPolicy?.spec || {};

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;
    const name = metadata.name;
    const namespace = metadata.namespace;

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-networkpolicy-${namespace}/${name}`;
        openTab({
            id: tabId,
            resourceMeta: { kind: 'NetworkPolicy', name, namespace },
            context: resourceContext,
            title: `${name}`,
            icon: ShieldCheckIcon,
            actionLabel: 'Edit',
            content: (
                <YamlEditor
                    resourceType="networkpolicy"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-networkpolicy-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'NetworkPolicy', name, namespace },
            context: resourceContext,
            title: `${name}`,
            icon: ShieldCheckIcon,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="networkpolicy"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                />
            )
        });
    };

    return (
        <div className="object-details flex flex-col h-full bg-background">
            {/* Header Bar */}
            <div className="object-heading">
                <div className="object-heading-content">
                    <ObjectTitle kind="NetworkPolicy" name={name} namespace={namespace} />
                    {/* Action Icons */}
                    <div className="object-actions">
                        <button
                            onClick={handleEditYaml}
                            className={`p-1.5 rounded transition-colors ${isStale ? 'text-gray-600 cursor-not-allowed' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                            title="Edit YAML"
                            disabled={!!isStale}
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
                <PolicyPeers item={networkPolicy} stale={!!isStale} />

                {/* Details */}
                <DetailSection title="Details">
                    <DetailRow label="Name" value={name} />
                    <DetailRow label="Namespace" value={namespace} />
                    <DetailRow label="Pod Selector" value={selectorSummary(spec.podSelector ?? {})} />
                    <DetailRow label="Policy Types" value={spec.policyTypes?.join(', ') || (spec.egress?.length ? 'Ingress, Egress (default)' : 'Ingress (default)')} />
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
