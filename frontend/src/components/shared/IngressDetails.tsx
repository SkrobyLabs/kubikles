import { IngressRoutes } from './inspection/Routes';
import React from 'react';
import { PencilSquareIcon, ShareIcon, GlobeAltIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, LabelsDisplay, AnnotationsDisplay, StatusBadge, CopyableLabel } from './DetailComponents';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';

export default function IngressDetails({ ingress, tabContext = '' }: any) {
    const { currentContext } = useK8s();
    const { openTab, closeTab } = useUI();

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;

    const name = ingress.metadata?.name;
    const namespace = ingress.metadata?.namespace;
    const labels = ingress.metadata?.labels || {};
    const annotations = ingress.metadata?.annotations || {};
    const spec = ingress.spec || {};
    const status = ingress.status || {};

    const ingressClassName = spec.ingressClassName || annotations['kubernetes.io/ingress.class'] || '-';
    const rules = spec.rules || [];
    const defaultBackend = spec.defaultBackend;
    const loadBalancer = status.loadBalancer?.ingress || [];

    // Determine ingress status - "Active" only if we have addresses assigned
    const getIngressStatus = () => {
        if (loadBalancer.length > 0) {
            const hasAddress = loadBalancer.some((lb: any) => lb.ip || lb.hostname);
            if (hasAddress) return { status: 'Active', variant: 'success' };
        }
        // Check if there are any rules defined
        if (rules.length === 0 && !defaultBackend) {
            return { status: 'No Rules', variant: 'error' };
        }
        return { status: 'Pending', variant: 'warning' };
    };

    const ingressStatus = getIngressStatus();

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-ingress-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Edit',
            resourceMeta: { kind: 'Ingress', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <YamlEditor
                    resourceType="ingress"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-ingress-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'Ingress', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="ingress"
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
                    <ObjectTitle kind="Ingress" name={name} namespace={namespace} />
                    <StatusBadge
                        status={ingressStatus.status}
                        variant={ingressStatus.variant}
                    />
                    <StatusBadge status={ingressClassName} variant="default" />
                    {/* Action Icons */}
                    <div className="object-actions">
                        <button
                            onClick={handleEditYaml}
                            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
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
                {/* Load Balancer Status */}
                {loadBalancer.length > 0 && (
                    <DetailSection title="Load Balancer">
                        <div className="space-y-1.5">
                            {loadBalancer.map((lb: any, idx: number) => (
                                <div key={idx} className="flex items-center gap-2">
                                    <GlobeAltIcon className="h-4 w-4 text-gray-400" />
                                    <CopyableLabel value={lb.ip || lb.hostname} />
                                </div>
                            ))}
                        </div>
                    </DetailSection>
                )}

                {!isStale && <IngressRoutes ingress={ingress} />}

                {/* Details */}
                <DetailSection title="Details">
                    <DetailRow label="Name" value={name} />
                    <DetailRow label="Namespace" value={namespace} />
                    <DetailRow label="Ingress Class" value={ingressClassName} />
                    <DetailRow label="Created">
                        <span title={ingress.metadata?.creationTimestamp}>
                            {formatAge(ingress.metadata?.creationTimestamp)} ago
                        </span>
                    </DetailRow>
                    <DetailRow label="UID">
                        <CopyableLabel value={ingress.metadata?.uid?.substring(0, 8) + '...'} copyValue={ingress.metadata?.uid} />
                    </DetailRow>
                </DetailSection>

                {/* Labels */}
                <DetailSection title="Labels">
                    <LabelsDisplay labels={labels} />
                </DetailSection>

                {/* Annotations */}
                <DetailSection title="Annotations">
                    <AnnotationsDisplay annotations={annotations} />
                </DetailSection>
            </div>
        </div>
    );
}
