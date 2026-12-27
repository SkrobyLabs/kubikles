import { AdmissionDetails } from './inspection/Admission';
import React from 'react';
import { PencilSquareIcon, ShareIcon, FingerPrintIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, LabelsDisplay, AnnotationsDisplay, CopyableLabel } from './DetailComponents';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';

export default function MutatingWebhookDetails({ webhook, tabContext = '' }: any) {
    const { currentContext } = useK8s();
    const { openTab, closeTab } = useUI();

    const metadata = webhook?.metadata || {};
    const webhooks = webhook?.webhooks || [];

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;
    const name = metadata.name;

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-mutatingwebhook-${name}`;
        openTab({
            id: tabId,
            resourceMeta: { kind: 'MutatingWebhookConfiguration', name },
            context: resourceContext,
            title: `${name}`,
            icon: FingerPrintIcon,
            actionLabel: 'Edit',
            content: (
                <YamlEditor
                    resourceType="mutatingwebhookconfiguration"
                    namespace=""
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-mutatingwebhook-${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'MutatingWebhookConfiguration', name },
            context: resourceContext,
            title: `${name}`,
            icon: FingerPrintIcon,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="mutatingwebhookconfiguration"
                    namespace=""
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
                    <ObjectTitle kind="MutatingWebhook" name={name} />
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
                <AdmissionDetails webhooks={webhooks} stale={!!isStale} mutating />

                {/* Details */}
                <DetailSection title="Details">
                    <DetailRow label="Name" value={name} />
                    <DetailRow label="Webhooks" value={webhooks.length} />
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
