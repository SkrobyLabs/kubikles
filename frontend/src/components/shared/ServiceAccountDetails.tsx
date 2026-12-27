import { AccountUsage } from './inspection/AccessPanels';
import React from 'react';
import { PencilSquareIcon, ShareIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailSection, DetailRow, LabelsDisplay, AnnotationsDisplay } from './DetailComponents';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';

export default function ServiceAccountDetails({ serviceAccount, tabContext = '' }: any) {
    const { currentContext } = useK8s();
    const { openTab, closeTab } = useUI();

    const metadata = serviceAccount?.metadata || {};
    const secrets = serviceAccount?.secrets || [];
    const imagePullSecrets = serviceAccount?.imagePullSecrets || [];
    const automountToken = serviceAccount?.automountServiceAccountToken;

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;
    const name = metadata.name;
    const namespace = metadata.namespace;

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-serviceaccount-${namespace}/${name}`;
        openTab({
            id: tabId,
            resourceMeta: { kind: 'ServiceAccount', name, namespace },
            context: resourceContext,
            title: `${name}`,
            actionLabel: 'Edit',
            content: (
                <YamlEditor
                    resourceType="serviceaccount"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-serviceaccount-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'ServiceAccount', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="serviceaccount"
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
                    <ObjectTitle kind="ServiceAccount" name={name} namespace={namespace} />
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
                {!isStale && <AccountUsage account={serviceAccount} />}
                {/* Details */}
                <DetailSection title="Details">
                    <DetailRow label="Name" value={name} />
                    <DetailRow label="Namespace" value={namespace} />
                    <DetailRow label="Created">
                        <span title={metadata.creationTimestamp}>
                            {formatAge(metadata.creationTimestamp)} ago
                        </span>
                    </DetailRow>
                    <DetailRow label="Automount Token">
                        {automountToken === false ? (
                            <span className="text-yellow-400">Disabled</span>
                        ) : (
                            <span className="text-green-400">Enabled (default)</span>
                        )}
                    </DetailRow>
                </DetailSection>

                {/* Secrets */}
                <DetailSection title={`Secrets (${secrets.length})`}>
                    {secrets.length === 0 ? (
                        <span className="text-gray-500">No secrets associated</span>
                    ) : (
                        <div className="space-y-2">
                            {secrets.map((secret: any, idx: number) => (
                                <div key={idx} className="flex items-center gap-2 bg-background-dark rounded border border-border p-3">
                                    <span className="text-sm text-gray-200">{secret.name}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </DetailSection>

                {/* Image Pull Secrets */}
                <DetailSection title={`Image Pull Secrets (${imagePullSecrets.length})`}>
                    {imagePullSecrets.length === 0 ? (
                        <span className="text-gray-500">No image pull secrets</span>
                    ) : (
                        <div className="space-y-2">
                            {imagePullSecrets.map((secret: any, idx: number) => (
                                <div key={idx} className="flex items-center gap-2 bg-background-dark rounded border border-border p-3">
                                    <span className="text-sm text-gray-200">{secret.name}</span>
                                </div>
                            ))}
                        </div>
                    )}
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
