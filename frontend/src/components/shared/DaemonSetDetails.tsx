import { DaemonCoverage } from './inspection/PlacementPanels';
import React, { useMemo, useState } from 'react';
import { PencilSquareIcon, DocumentTextIcon, ShareIcon, CubeIcon, ArrowPathIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { useNotification } from '~/context';
import { RestartDaemonSet } from '~/lib/wailsjs-adapter/go/app/App';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailRow, DetailSection, StatusBadge, CopyableLabel, WorkloadImagesRow, getUniqueContainerImages } from './DetailComponents';
import { entriesFromObject, matchesSearch, normalizeSearchTerm, NoSectionMatches, useSectionSearch } from './detailSearch';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';
import ControllerMetricsTab from './ControllerMetricsTab';
import ResourceEventsTab from './ResourceEventsTab';

const TAB_BASIC = 'basic';
const TAB_EVENTS = 'events';
const TAB_METRICS = 'metrics';

export default function DaemonSetDetails({ daemonSet, tabContext = '' }: { daemonSet: any; tabContext?: string }) {
    const { currentContext } = useK8s();
    const { openTab, closeTab, navigateWithSearch, getDetailTab, setDetailTab } = useUI();
    const { addNotification } = useNotification();
    const activeTab = getDetailTab('daemonset', TAB_BASIC);
    const setActiveTab = (tab: string) => setDetailTab('daemonset', tab);

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;

    const name = daemonSet.metadata?.name;
    const namespace = daemonSet.metadata?.namespace;
    const uid = daemonSet.metadata?.uid;
    const labels = daemonSet.metadata?.labels || {};
    const annotations = daemonSet.metadata?.annotations || {};
    const { sectionSearch, getSectionTerm, renderSearch } = useSectionSearch();
    const spec = daemonSet.spec || {};
    const status = daemonSet.status || {};

    const desiredNumberScheduled = status.desiredNumberScheduled ?? 0;
    const currentNumberScheduled = status.currentNumberScheduled ?? 0;
    const numberReady = status.numberReady ?? 0;
    const numberAvailable = status.numberAvailable ?? 0;
    const numberMisscheduled = status.numberMisscheduled ?? 0;
    const updatedNumberScheduled = status.updatedNumberScheduled ?? 0;

    const selector = spec.selector?.matchLabels || {};
    const updateStrategy = spec.updateStrategy?.type || 'RollingUpdate';
    const imageStrings = getUniqueContainerImages(spec.template?.spec);
    const detailRows: any[] = [
        { label: 'Name', value: name },
        { label: 'Namespace', value: namespace },
        { label: 'Update Strategy', value: updateStrategy },
        {
            label: 'Created',
            value: `${formatAge(daemonSet.metadata?.creationTimestamp)} ago`,
            title: daemonSet.metadata?.creationTimestamp
        },
        {
            label: 'UID',
            value: daemonSet.metadata?.uid?.substring(0, 8) + '...',
            copyValue: daemonSet.metadata?.uid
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
        const tabId = `${resourceContext}-yaml-daemonset-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Edit',
            resourceMeta: { kind: 'DaemonSet', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <YamlEditor
                    resourceType="daemonset"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-daemonset-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'DaemonSet', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="daemonset"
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
            await RestartDaemonSet(namespace, name);
            addNotification({ type: 'success', message: `Restarted daemonset ${name}` });
        } catch (error: any) {
            addNotification({ type: 'error', message: `Failed to restart ${name}: ${error.message || error}` });
        }
    };

    const getStatus = () => {
        if (numberReady === desiredNumberScheduled && desiredNumberScheduled > 0) return 'success';
        if (numberReady > 0) return 'warning';
        if (desiredNumberScheduled === 0) return 'default';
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
                    <ObjectTitle kind="DaemonSet" name={name} namespace={namespace} />
                    <StatusBadge
                        status={`${numberReady}/${desiredNumberScheduled}`}
                        variant={getStatus()}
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
                    controllerType="daemonset"
                    isStale={!!isStale}
                />
            ) : activeTab === TAB_EVENTS ? (
                <ResourceEventsTab
                    kind="DaemonSet"
                    namespace={namespace}
                    name={name}
                    uid={uid}
                    isStale={!!isStale}
                    matchLabels={selector}
                />
            ) : (
            <div className="min-h-0 flex-1 overflow-auto p-4">
                {/* Status */}
                <DetailSection title="Status">
                    <div className="grid grid-cols-3 gap-4 mb-2">
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className="text-2xl font-bold text-gray-200">{desiredNumberScheduled}</div>
                            <div className="text-xs text-gray-500">Desired</div>
                        </div>
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className="text-2xl font-bold text-gray-200">{currentNumberScheduled}</div>
                            <div className="text-xs text-gray-500">Current</div>
                        </div>
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className={`text-2xl font-bold ${numberReady === desiredNumberScheduled ? 'text-green-400' : 'text-yellow-400'}`}>
                                {numberReady}
                            </div>
                            <div className="text-xs text-gray-500">Ready</div>
                        </div>
                    </div>
                    <div className="grid grid-cols-3 gap-4 mb-2">
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className="text-2xl font-bold text-gray-200">{numberAvailable}</div>
                            <div className="text-xs text-gray-500">Available</div>
                        </div>
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className="text-2xl font-bold text-gray-200">{updatedNumberScheduled}</div>
                            <div className="text-xs text-gray-500">Updated</div>
                        </div>
                        <div className="text-center p-3 bg-background-dark rounded border border-border">
                            <div className={`text-2xl font-bold ${numberMisscheduled > 0 ? 'text-red-400' : 'text-gray-200'}`}>
                                {numberMisscheduled}
                            </div>
                            <div className="text-xs text-gray-500">Misscheduled</div>
                        </div>
                    </div>
                    <button
                        onClick={handleViewPods}
                        className="text-sm text-primary hover:text-primary/80 hover:underline"
                    >
                        View Pods →
                    </button>
                </DetailSection>

                {!isStale && <DaemonCoverage daemon={daemonSet} />}
                {/* Details */}
                <DetailSection title="Details" headerAction={renderSearch('details', 'Search details...')}>
                    {filteredDetailRows.map((row: any) => (
                        <React.Fragment key={row.label}>
                            <DetailRow label={row.label}>
                                {row.label === 'UID' ? (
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
        </div>
    );
}
