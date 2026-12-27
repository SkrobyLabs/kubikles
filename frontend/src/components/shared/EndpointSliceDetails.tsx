import { SliceGroups } from './inspection/Backends';
import React from 'react';
import { PencilSquareIcon, ShareIcon, QueueListIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, LabelsDisplay, AnnotationsDisplay, CopyableLabel } from './DetailComponents';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';

export default function EndpointSliceDetails({ endpointSlice, tabContext = '' }: { endpointSlice: any; tabContext?: string }) {
    const { currentContext } = useK8s();
    const { openTab, closeTab } = useUI();

    const metadata = endpointSlice?.metadata || {};
    const ports = endpointSlice?.ports || [];

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;
    const name = metadata.name;
    const namespace = metadata.namespace;

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-endpointslice-${namespace}/${name}`;
        openTab({
            id: tabId,
            resourceMeta: { kind: 'EndpointSlice', name, namespace },
            context: resourceContext,
            title: `${name}`,
            icon: QueueListIcon,
            actionLabel: 'Edit',
            content: (
                <YamlEditor
                    resourceType="endpointslice"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-endpointslice-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'EndpointSlice', name, namespace },
            context: resourceContext,
            title: `${name}`,
            icon: QueueListIcon,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="endpointslice"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                />
            )
        });
    };

    const getServiceName = () => {
        return metadata.labels?.['kubernetes.io/service-name'] || '-';
    };

    return (
        <div className="object-details flex flex-col h-full bg-background">
            {/* Header Bar */}
            <div className="object-heading">
                <div className="object-heading-content">
                    <ObjectTitle kind="EndpointSlice" name={name} namespace={namespace} />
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
                {/* Ports */}
                {ports.length > 0 && (
                    <DetailSection title="Ports">
                        <div className="bg-background-dark rounded border border-border p-3">
                            <div className="grid grid-cols-3 gap-2 text-xs text-gray-500 mb-2">
                                <span>Name</span>
                                <span>Port</span>
                                <span>Protocol</span>
                            </div>
                            {ports.map((port: any, idx: number) => (
                                <div key={idx} className="grid grid-cols-3 gap-2 text-sm text-gray-200 py-1">
                                    <span className="font-mono">{port.name || '-'}</span>
                                    <span className="font-mono">{port.port}</span>
                                    <span>{port.protocol || 'TCP'}</span>
                                </div>
                            ))}
                        </div>
                    </DetailSection>
                )}

                {/* Endpoints */}
                <SliceGroups slices={[endpointSlice]} stale={!!isStale} single />

                {/* Details */}
                <DetailSection title="Details">
                    <DetailRow label="Name" value={name} />
                    <DetailRow label="Namespace" value={namespace} />
                    <DetailRow label="Address Type" value={endpointSlice?.addressType || '-'} />
                    <DetailRow label="Service" value={getServiceName()} />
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
