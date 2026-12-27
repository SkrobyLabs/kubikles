import React, { useMemo } from 'react';
import { ReadNotice, useRelated } from './inspection/related';
import { NamespaceHealth, ScopeNamespace } from './inspection/NamespaceHealth';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { GetNamespaceResourceCounts } from 'wailsjs/go/app/App';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, LabelsDisplay, AnnotationsDisplay, StatusBadge, ResourceCountBadge } from './DetailComponents';
import { LazyYamlEditor as YamlEditor } from '../lazy';
import NamespaceMetricsTab from './NamespaceMetricsTab';

const TAB_BASIC = 'basic';
const TAB_METRICS = 'metrics';

export default function NamespaceDetails({ namespace, tabContext = '' }: { namespace: any; tabContext?: string }) {
    const { currentContext, setSelectedNamespaces } = useK8s();
    const { openTab, closeTab, navigateWithSearch, getDetailTab, setDetailTab } = useUI();
    const activeTab = getDetailTab('namespace', TAB_BASIC);
    const setActiveTab = (tab: string) => setDetailTab('namespace', tab);

    // Check if this tab is stale
    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;

    const name = namespace.metadata?.name;

    const tabs = useMemo(() => [
        { id: TAB_BASIC, label: 'Overview' },
        { id: 'health', label: 'Health' },
        { id: TAB_METRICS, label: 'Metrics' },
    ], []);
    const labels = namespace.metadata?.labels || {};
    const annotations = namespace.metadata?.annotations || {};
    const status = namespace.status?.phase || 'Unknown';

    const counts = useRelated<any>(`counts/${name}`, !isStale && !!name && activeTab === TAB_BASIC, () => GetNamespaceResourceCounts(name));
    const resourceCounts = counts.value;

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-namespace-${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Edit',
            resourceMeta: { kind: 'Namespace', name },
            context: resourceContext,
            title: `${name}`,
            content: (
                <YamlEditor
                    resourceType="namespace"
                    namespace=""
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleNavigateToResource = (viewName: string) => {
        if (isStale) return;
        setSelectedNamespaces([name]);
        navigateWithSearch(viewName, '');
    };

    const getStatusVariant = (status: string) => {
        switch (status) {
            case 'Active': return 'success';
            case 'Terminating': return 'warning';
            default: return 'default';
        }
    };

    const resourceTypes = [
        { key: 'pods', label: 'Pods', view: 'pods' },
        { key: 'deployments', label: 'Deployments', view: 'deployments' },
        { key: 'statefulsets', label: 'StatefulSets', view: 'statefulsets' },
        { key: 'daemonsets', label: 'DaemonSets', view: 'daemonsets' },
        { key: 'replicasets', label: 'ReplicaSets', view: 'replicasets' },
        { key: 'jobs', label: 'Jobs', view: 'jobs' },
        { key: 'cronjobs', label: 'CronJobs', view: 'cronjobs' },
        { key: 'services', label: 'Services', view: 'services' },
        { key: 'ingresses', label: 'Ingresses', view: 'ingresses' },
        { key: 'configmaps', label: 'ConfigMaps', view: 'configmaps' },
        { key: 'secrets', label: 'Secrets', view: 'secrets' },
        { key: 'pvcs', label: 'PVCs', view: 'pvcs' },
    ];

    const renderTabContent = () => {
        switch (activeTab) {
            case TAB_BASIC:
                return (
                    <div className="h-full overflow-auto p-4">
                        <div className="inspection-line">
                            {!isStale && <ScopeNamespace name={name} label="Scope this tab and open Pods" />}
                            {namespace.metadata?.deletionTimestamp && <strong className="inspection-warning">Terminating for {formatAge(namespace.metadata.deletionTimestamp)}</strong>}
                        </div>
                        <DetailSection title="Resources">
                            {counts.loading ? (
                                <div className="text-gray-500 text-sm">Loading resource counts...</div>
                            ) : resourceCounts ? (
                                <div className="inspection-grid">
                                    {resourceTypes.map(({ key, label, view }) => (
                                        resourceCounts.unavailable?.[key] ? <div key={key} className="inspection-stat">{label}<b>{resourceCounts.unavailable[key]}</b></div> :
                                        <ResourceCountBadge
                                            key={key}
                                            count={resourceCounts[key] ?? '—'}
                                            label={label}
                                            onClick={() => handleNavigateToResource(view)}
                                        />
                                    ))}
                                </div>
                            ) : (
                                isStale ? <p>Return to {resourceContext} for counts.</p> : <ReadNotice resource="resource counts" state={counts} />
                            )}
                        </DetailSection>

                        {/* Basic Info */}
                        <DetailSection title="Details">
                            <DetailRow label="Name" value={name} />
                            <DetailRow label="Status">
                                <StatusBadge status={status} variant={getStatusVariant(status)} />
                            </DetailRow>
                            <DetailRow label="Created">
                                <span title={namespace.metadata?.creationTimestamp}>
                                    {formatAge(namespace.metadata?.creationTimestamp)} ago
                                </span>
                            </DetailRow>
                            <DetailRow label="UID" value={namespace.metadata?.uid} />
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
                );
            case 'health':
                return isStale ? <p className="inspection-message p-4">Return to {resourceContext} to inspect workload health.</p> :
                    <div className="h-full overflow-auto p-4"><NamespaceHealth namespace={namespace} /></div>;
            case TAB_METRICS:
                return (
                    <NamespaceMetricsTab
                        namespace={namespace}
                        isStale={!!isStale}
                    />
                );
            default:
                return null;
        }
    };

    return (
        <div className="object-details flex flex-col h-full bg-background">
            {/* Header Bar */}
            <div className="object-heading">
                <div className="object-heading-content">
                    <ObjectTitle kind="Namespace" name={name} />
                    <StatusBadge status={status} variant={getStatusVariant(status)} />
                    {/* Tab Toggle */}
                    <div className="object-tabs">
                        {tabs.map((tab) => (
                            <button
                                key={tab.id}
                                aria-pressed={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}
                                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                                    activeTab === tab.id
                                        ? 'bg-primary text-white'
                                        : 'text-gray-400 hover:text-white'
                                }`}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>
                    {/* Action Icons */}
                    <div className="object-actions">
                        <button
                            onClick={handleEditYaml}
                            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            title="Edit YAML"
                            disabled={!!isStale}
                        >
                            <PencilSquareIcon className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Content Area */}
            <div className="flex-1 overflow-hidden">
                {renderTabContent()}
            </div>
        </div>
    );
}
