import { StatefulPlacement } from './inspection/PlacementPanels';
import React, { useMemo, useState, useEffect, useCallback } from 'react';
import { PencilSquareIcon, DocumentTextIcon, ShareIcon, CubeIcon, ArrowPathIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { useNotification } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, StatusBadge, CopyableLabel, WorkloadImagesRow, getUniqueContainerImages } from './DetailComponents';
import { entriesFromObject, matchesSearch, normalizeSearchTerm, NoSectionMatches, useSectionSearch } from './detailSearch';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';
import ControllerMetricsTab from './ControllerMetricsTab';
import ResourceEventsTab from './ResourceEventsTab';
import ScaleModal from './ScaleModal';
import { ScaleStatefulSet, RestartStatefulSet } from '~/lib/wailsjs-adapter/go/app/App';
import { useResourceWatcher } from '~/hooks/useResourceWatcher';
import { useCompletionPolling } from '~/hooks/useCompletionPolling';
import { GetStatefulSetYaml } from '~/lib/wailsjs-adapter/go/app/App';
// @ts-ignore - no declaration file for js-yaml
import yaml from 'js-yaml';

const TAB_BASIC = 'basic';
const TAB_EVENTS = 'events';
const TAB_METRICS = 'metrics';

export default function StatefulSetDetails({ statefulSet: initialStatefulSet, tabContext = '' }: { statefulSet: any; tabContext?: string }) {
    const { currentContext } = useK8s();
    const { openTab, closeTab, navigateWithSearch, getDetailTab, setDetailTab } = useUI();
    const { addNotification } = useNotification();
    const activeTab = getDetailTab('statefulset', TAB_BASIC);
    const setActiveTab = (tab: string) => setDetailTab('statefulset', tab);
    const [showScaleModal, setShowScaleModal] = useState(false);
    const [optimisticReplicas, setOptimisticReplicas] = useState<number | null>(null);

    // Track the current statefulset state, updating from watcher
    const [statefulSet, setStatefulSet] = useState(initialStatefulSet);

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;

    const name = statefulSet.metadata?.name;
    const namespace = statefulSet.metadata?.namespace;
    const uid = statefulSet.metadata?.uid;
    const labels = statefulSet.metadata?.labels || {};
    const annotations = statefulSet.metadata?.annotations || {};
    const { sectionSearch, getSectionTerm, renderSearch } = useSectionSearch();

    // Subscribe to statefulset updates for this specific resource
    const handleWatcherEvent = useCallback((event: any) => {
        // Only update if this event is for our specific statefulset
        if (event.resource?.metadata?.uid === uid) {
            if (event.type === 'MODIFIED' || event.type === 'ADDED') {
                setStatefulSet(event.resource);
            }
        }
    }, [uid]);

    useResourceWatcher(
        'statefulsets',
        namespace || '',
        handleWatcherEvent,
        Boolean(namespace && !isStale)
    );
    useCompletionPolling(Boolean(namespace && name && !isStale), async (isCurrent) => {
        const latest = yaml.load(await GetStatefulSetYaml(namespace, name));
        if (latest && isCurrent()) setStatefulSet(latest);
    }, [namespace, name, resourceContext], true);
    const spec = statefulSet.spec || {};
    const status = statefulSet.status || {};

    const actualReplicas = spec.replicas ?? 0;
    const replicas = optimisticReplicas !== null ? optimisticReplicas : actualReplicas;

    // Clear optimistic update when watcher updates the actual value
    useEffect(() => {
        if (optimisticReplicas !== null && actualReplicas === optimisticReplicas) {
            setOptimisticReplicas(null);
        }
    }, [actualReplicas, optimisticReplicas]);
    const readyReplicas = status.readyReplicas ?? 0;
    const currentReplicas = status.currentReplicas ?? 0;
    const updatedReplicas = status.updatedReplicas ?? 0;

    const selector = spec.selector?.matchLabels || {};
    const serviceName = spec.serviceName || '';
    const podManagementPolicy = spec.podManagementPolicy || 'OrderedReady';
    const updateStrategy = spec.updateStrategy?.type || 'RollingUpdate';
    const volumeClaimTemplates = spec.volumeClaimTemplates || [];
    const imageStrings = getUniqueContainerImages(spec.template?.spec);
    const detailRows: any[] = [
        { label: 'Name', value: name },
        { label: 'Namespace', value: namespace },
        { label: 'Service Name', value: serviceName || '-', action: 'service' },
        { label: 'Pod Management', value: podManagementPolicy },
        { label: 'Update Strategy', value: updateStrategy },
        {
            label: 'Created',
            value: `${formatAge(statefulSet.metadata?.creationTimestamp)} ago`,
            title: statefulSet.metadata?.creationTimestamp
        },
        {
            label: 'UID',
            value: statefulSet.metadata?.uid?.substring(0, 8) + '...',
            copyValue: statefulSet.metadata?.uid
        },
    ];
    const selectorEntries = useMemo(() => entriesFromObject(selector), [selector]);
    const labelEntries = useMemo(() => entriesFromObject(labels), [labels]);
    const annotationEntries = useMemo(() => entriesFromObject(annotations), [annotations]);
    const filteredDetailRows = useMemo(() => detailRows.filter((row) => matchesSearch([
        row.label,
        row.value,
        row.copyValue,
        row.title,
    ], getSectionTerm('details'))), [detailRows, sectionSearch]);
    const detailsTermMatchesImages = matchesSearch(['Images', ...imageStrings], getSectionTerm('details'));
    const filteredVolumeClaimTemplates = useMemo(() => volumeClaimTemplates.filter((vct: any) => matchesSearch([
        vct.metadata?.name,
        vct.spec?.resources?.requests?.storage,
        vct.spec?.accessModes?.join(', '),
        vct.spec?.storageClassName,
        vct.spec?.volumeMode,
    ], getSectionTerm('volumeClaimTemplates'))), [volumeClaimTemplates, sectionSearch]);
    const filteredSelector = useMemo(() => selectorEntries.filter((entry) => matchesSearch([
        entry.key,
        entry.value,
        entry.display,
    ], getSectionTerm('selector'))), [selectorEntries, sectionSearch]);
    const filteredLabels = useMemo(() => labelEntries.filter((entry) => matchesSearch([
        entry.key,
        entry.value,
        entry.display,
    ], getSectionTerm('labels'))), [labelEntries, sectionSearch]);
    const filteredAnnotations = useMemo(() => annotationEntries.filter((entry) => matchesSearch([
        entry.key,
        entry.value,
        entry.display,
    ], getSectionTerm('annotations'))), [annotationEntries, sectionSearch]);

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-statefulset-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Edit',
            resourceMeta: { kind: 'StatefulSet', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <YamlEditor
                    resourceType="statefulset"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-statefulset-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'StatefulSet', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="statefulset"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                />
            )
        });
    };

    const handleViewPods = () => {
        const selectorParts = Object.entries(selector).map(([k, v]) => `${k}=${v}`);
        if (selectorParts.length > 0) {
            navigateWithSearch('pods', `labels:"${selectorParts.join(',')}"`);
        }
    };

    const handleRestart = async () => {
        try {
            await RestartStatefulSet(namespace, name);
            addNotification({ type: 'success', message: `Restarted statefulset ${name}` });
        } catch (error: any) {
            addNotification({ type: 'error', message: `Failed to restart ${name}: ${error.message || error}` });
        }
    };

    const handleScale = async (newReplicas: number) => {
        try {
            await ScaleStatefulSet(namespace, name, newReplicas);
            // Optimistically update the UI
            setOptimisticReplicas(newReplicas);
            addNotification({
                type: 'success',
                message: `Scaled ${name} to ${newReplicas} replica${newReplicas !== 1 ? 's' : ''}`
            });
        } catch (error: any) {
            addNotification({
                type: 'error',
                message: `Failed to scale ${name}: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
            throw error;
        }
    };

    const handleViewService = () => {
        if (serviceName) {
            navigateWithSearch('services', `name:"${serviceName}" namespace:"${namespace}"`);
        }
    };

    const getReplicaStatus = () => {
        if (readyReplicas === replicas && replicas > 0) return 'success';
        if (readyReplicas > 0) return 'warning';
        if (replicas === 0) return 'default';
        return 'error';
    };

    const tabs = useMemo(() => [
        { id: TAB_BASIC, label: 'Overview' },
        { id: TAB_EVENTS, label: 'Events' },
        { id: TAB_METRICS, label: 'Metrics' },
    ], []);

    return (
        <div className="object-details flex flex-col h-full bg-background">
            {/* Header Bar */}
            <div className="object-heading">
                <div className="object-heading-content">
                    <ObjectTitle kind="StatefulSet" name={name} namespace={namespace} />
                    <StatusBadge
                        status={`${readyReplicas}/${replicas}`}
                        variant={getReplicaStatus()}
                    />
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
                            onClick={handleViewPods}
                            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            title="View Pods"
                        >
                            <CubeIcon className="w-4 h-4" />
                        </button>
                        <button
                            onClick={handleEditYaml}
                            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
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
                        <button
                            onClick={handleRestart}
                            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            title="Restart"
                            disabled={!!isStale}
                        >
                            <ArrowPathIcon className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Content Area */}
            {activeTab === TAB_METRICS ? (
                <ControllerMetricsTab
                    namespace={namespace}
                    name={name}
                    controllerType="statefulset"
                    isStale={!!isStale}
                />
            ) : activeTab === TAB_EVENTS ? (
                <ResourceEventsTab
                    kind="StatefulSet"
                    namespace={namespace}
                    name={name}
                    uid={uid}
                    isStale={!!isStale}
                    matchLabels={selector}
                />
            ) : (
            <div className="min-h-0 flex-1 overflow-auto p-4">
                {/* Replica Status */}
                <DetailSection title="Replicas">
                    <div className="grid grid-cols-4 gap-4 mb-2">
                        <button
                            onClick={() => setShowScaleModal(true)}
                            className="text-center p-3 bg-background-dark rounded border border-border hover:border-primary/50 hover:bg-primary/10 cursor-pointer transition-colors"
                            title="Click to scale"
                        >
                            <div className="text-2xl font-bold text-gray-200">{replicas}</div>
                            <div className="text-xs text-gray-500">Desired</div>
                        </button>
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className={`text-2xl font-bold ${readyReplicas === replicas ? 'text-green-400' : 'text-yellow-400'}`}>
                                {readyReplicas}
                            </div>
                            <div className="text-xs text-gray-500">Ready</div>
                        </div>
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className="text-2xl font-bold text-gray-200">{currentReplicas}</div>
                            <div className="text-xs text-gray-500">Current</div>
                        </div>
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className="text-2xl font-bold text-gray-200">{updatedReplicas}</div>
                            <div className="text-xs text-gray-500">Updated</div>
                        </div>
                    </div>
                    <button
                        onClick={handleViewPods}
                        className="text-sm text-primary hover:text-primary/80 hover:underline"
                    >
                        View Pods →
                    </button>
                </DetailSection>

                {!isStale && <StatefulPlacement set={statefulSet} />}
                {/* Details */}
                <DetailSection title="Details" headerAction={renderSearch('details', 'Search details...')}>
                    {filteredDetailRows.map((row: any) => (
                        <React.Fragment key={row.label}>
                            <DetailRow label={row.label}>
                                {row.label === 'Service Name' ? (
                                    serviceName ? (
                                        <button
                                            onClick={handleViewService}
                                            className="text-primary hover:text-primary/80 hover:underline"
                                        >
                                            {serviceName}
                                        </button>
                                    ) : (
                                        <span className="text-gray-500">-</span>
                                    )
                                ) : row.label === 'UID' ? (
                                    <CopyableLabel value={row.value} copyValue={row.copyValue} />
                                ) : row.title ? (
                                    <span title={row.title}>{row.value}</span>
                                ) : (
                                    row.value
                                )}
                            </DetailRow>
                            {row.label === 'Namespace' && detailsTermMatchesImages && (
                                <WorkloadImagesRow podSpec={spec.template?.spec} />
                            )}
                        </React.Fragment>
                    ))}
                    {filteredDetailRows.length === 0 && detailsTermMatchesImages && <WorkloadImagesRow podSpec={spec.template?.spec} />}
                    {normalizeSearchTerm(getSectionTerm('details')) && !detailsTermMatchesImages && filteredDetailRows.length === 0 && (
                        <NoSectionMatches term={getSectionTerm('details')} />
                    )}
                </DetailSection>

                {/* Volume Claim Templates */}
                {volumeClaimTemplates.length > 0 && (
                    <DetailSection title="Volume Claim Templates" headerAction={renderSearch('volumeClaimTemplates', 'Search templates...')}>
                        <div className="space-y-2">
                            {filteredVolumeClaimTemplates.map((vct: any, idx: number) => (
                                <div key={idx} className="p-2 bg-background-dark rounded border border-border">
                                    <div className="text-sm font-medium text-gray-300">{vct.metadata?.name}</div>
                                    <div className="text-xs text-gray-500 mt-1">
                                        {vct.spec?.resources?.requests?.storage || 'N/A'} - {vct.spec?.accessModes?.join(', ') || 'N/A'}
                                    </div>
                                </div>
                            ))}
                            {normalizeSearchTerm(getSectionTerm('volumeClaimTemplates')) && filteredVolumeClaimTemplates.length === 0 && (
                                <NoSectionMatches term={getSectionTerm('volumeClaimTemplates')} />
                            )}
                        </div>
                    </DetailSection>
                )}

                {/* Selector */}
                <DetailSection title="Selector" headerAction={renderSearch('selector', 'Search selector...')}>
                    {selectorEntries.length === 0 ? (
                        <span className="text-gray-500">None</span>
                    ) : filteredSelector.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                            {filteredSelector.map((entry) => (
                                <CopyableLabel key={entry.key} value={entry.display} />
                            ))}
                        </div>
                    ) : (
                        <NoSectionMatches term={getSectionTerm('selector')} />
                    )}
                </DetailSection>

                {/* Labels */}
                <DetailSection title="Labels" headerAction={renderSearch('labels', 'Search labels...')}>
                    {labelEntries.length === 0 ? (
                        <span className="text-gray-500">None</span>
                    ) : filteredLabels.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                            {filteredLabels.map((entry) => (
                                <CopyableLabel key={entry.key} value={entry.display} />
                            ))}
                        </div>
                    ) : (
                        <NoSectionMatches term={getSectionTerm('labels')} />
                    )}
                </DetailSection>

                {/* Annotations */}
                <DetailSection title="Annotations" headerAction={renderSearch('annotations', 'Search annotations...')}>
                    {annotationEntries.length === 0 ? (
                        <span className="text-gray-500">None</span>
                    ) : filteredAnnotations.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                            {filteredAnnotations.map((entry) => (
                                <CopyableLabel
                                    key={entry.key}
                                    value={entry.key.length > 40 ? `${entry.key.substring(0, 40)}...` : entry.key}
                                    copyValue={entry.display}
                                    className="bg-purple-500/10 border-purple-500/30"
                                />
                            ))}
                        </div>
                    ) : (
                        <NoSectionMatches term={getSectionTerm('annotations')} />
                    )}
                </DetailSection>
            </div>
            )}

            {/* Scale Modal */}
            {showScaleModal && (
                <ScaleModal
                    resourceType="StatefulSet"
                    resourceName={name}
                    namespace={namespace}
                    currentReplicas={replicas}
                    workload={statefulSet}
                    onScale={handleScale}
                    onClose={() => setShowScaleModal(false)}
                />
            )}
        </div>
    );
}
