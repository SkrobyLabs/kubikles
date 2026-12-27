import React, { useMemo, useState } from 'react';
import { ZoomLevel, ColorMode, ResourceMaxes, PodMetricsMap, getPodSquareColor, getNamespaceColor, sortPods, cardHeight, getPodSquareSize, getMaxVisiblePods } from './topologyUtils';
import { NodeMetricBars } from '../nodes/NodeMetricCells';
import { getConditionsSummary } from '../nodes/semantics';

/** Show top N namespaces in the close-zoom breakdown */
const MAX_NAMESPACE_LABELS = 5;

interface TopologyNodeData {
    nodeName: string;
    podsLoaded: boolean;
    podError?: string;
    onRetry: (name: string) => void;
    onInspectNode: (node: any) => void;
    node: any;
    pods: any[];
    metrics: any | null;
    metricsAvailable: boolean | null;
    zoomLevel: ZoomLevel;
    colorMode: ColorMode;
    resourceMaxes: ResourceMaxes;
    podMetrics?: PodMetricsMap;
    isReady: boolean;
    isUnschedulable: boolean;
    taintCount: number;
    dimmedNamespaces: Set<string>;
    onPodHover: (e: React.MouseEvent | React.FocusEvent, pod: any) => void;
    onPodHoverEnd: () => void;
    onInspect: (pod: any) => void;
    onActions: (pod: any, anchor: HTMLElement) => void;
    onNamespaceToggle: (ns: string) => void;
}

/** Enter inspects immediately. Click or Shift+F10 opens the action menu. */
const PodSquare = React.memo(function PodSquare({
    pod,
    zoomLevel,
    colorMode,
    resourceMaxes,
    podMetrics,
    isDimmed,
    onHover,
    onHoverEnd,
    onInspect,
    onActions,
}: {
    pod: any;
    zoomLevel: ZoomLevel;
    colorMode: ColorMode;
    resourceMaxes: ResourceMaxes;
    podMetrics?: PodMetricsMap;
    isDimmed: boolean;
    onHover: (e: React.MouseEvent | React.FocusEvent, pod: any) => void;
    onHoverEnd: () => void;
    onInspect: (pod: any) => void;
    onActions: (pod: any, anchor: HTMLElement) => void;
}) {
    const bgColor = getPodSquareColor(pod, colorMode, resourceMaxes, podMetrics);
    const size = getPodSquareSize(zoomLevel);

    return (
        <div
            className="nodrag cursor-pointer rounded-sm"
            data-node-action
            aria-keyshortcuts="Enter Shift+F10"
            aria-description="Enter for details. Shift+F10 for pod actions."
            onClick={event => { event.stopPropagation(); onActions(pod, event.currentTarget); }}
            onContextMenu={event => {
                event.preventDefault();
                event.stopPropagation();
                onActions(pod, event.currentTarget);
            }}
            data-pod-uid={pod.metadata?.uid}
            role="button" tabIndex={0}
            aria-label={`Inspect ${pod.metadata?.namespace}/${pod.metadata?.name}`}
            aria-describedby="topology-pod-tip"
            onFocus={e => onHover(e, pod)}
            onBlur={onHoverEnd}
            onKeyDown={e => {
                if (e.key === 'Escape') onHoverEnd();
                if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                    e.preventDefault();
                    e.stopPropagation();
                    onActions(pod, e.currentTarget);
                    return;
                }
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                e.stopPropagation();
                onHoverEnd();
                onInspect(pod);
            }}
            style={{
                backgroundColor: bgColor,
                width: size,
                height: size,
                minWidth: size,
                minHeight: size,
                opacity: isDimmed ? 0.15 : 1,
            }}
            onMouseEnter={(e) => onHover(e, pod)}
            onMouseLeave={onHoverEnd}
        />
    );
});

/** Compare individual data fields so React.memo works even when the data wrapper
 *  object is a new reference (displayNodes spreads create fresh objects every sync). */
function areNodePropsEqual(prev: { data: TopologyNodeData }, next: { data: TopologyNodeData }): boolean {
    const a = prev.data;
    const b = next.data;
    return (
        a.node === b.node &&
        a.podsLoaded === b.podsLoaded &&
        a.podError === b.podError &&
        a.onInspect === b.onInspect &&
        a.onActions === b.onActions &&
        a.pods === b.pods &&
        a.metrics === b.metrics &&
        a.metricsAvailable === b.metricsAvailable &&
        a.zoomLevel === b.zoomLevel &&
        a.colorMode === b.colorMode &&
        a.resourceMaxes === b.resourceMaxes &&
        a.podMetrics === b.podMetrics &&
        a.isReady === b.isReady &&
        a.isUnschedulable === b.isUnschedulable &&
        a.taintCount === b.taintCount &&
        a.dimmedNamespaces === b.dimmedNamespaces
    );
}

/** Custom React Flow node for a K8s node */
const TopologyNodeComponent = React.memo(function TopologyNodeComponent({ data }: { data: TopologyNodeData }) {
    const {
        nodeName,
        node,
        podsLoaded,
        podError,
        onRetry,
        onInspectNode,
        pods,
        metrics,
        metricsAvailable,
        zoomLevel,
        colorMode,
        resourceMaxes,
        podMetrics,
        isReady,
        isUnschedulable,
        taintCount,
        dimmedNamespaces,
        onPodHover,
        onPodHoverEnd,
        onNamespaceToggle,
    } = data;

    const [expanded, setExpanded] = useState(false);
    const zone = node.metadata?.labels?.['topology.kubernetes.io/zone'] || node.metadata?.labels?.['failure-domain.beta.kubernetes.io/zone'];
    const alerts = getConditionsSummary(node).issues.filter(issue => !['NotReady', 'SchedulingDisabled'].includes(issue.type));
    const count = podsLoaded ? pods.length : zoomLevel === 'far' ? metrics?.podCount : undefined;

    const sortedPods = useMemo(() => sortPods(pods, colorMode, resourceMaxes, podMetrics), [pods, colorMode, resourceMaxes, podMetrics]);
    const podCount = sortedPods.length;
    const maxVisible = getMaxVisiblePods(zoomLevel);
    const visiblePods = expanded ? sortedPods : sortedPods.slice(0, maxVisible);
    const hiddenCount = expanded ? 0 : podCount - visiblePods.length;

    // Dynamic height based on pod count and square size
    const nodeHeight = cardHeight(visiblePods.length, zoomLevel);

    // Namespace labels for close zoom
    const namespaceStats = useMemo(() => {
        if (zoomLevel !== 'close') return [];
        const nsMap = new Map<string, number>();
        for (const pod of pods) {
            const ns = pod.metadata?.namespace || 'default';
            nsMap.set(ns, (nsMap.get(ns) || 0) + 1);
        }
        return Array.from(nsMap.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, MAX_NAMESPACE_LABELS);
    }, [zoomLevel, pods]);

    return (
        <div
            className="topology-card"
            data-node-name={nodeName}
            data-state={!isReady || alerts.length ? 'attention' : isUnschedulable ? 'cordoned' : 'ready'}
            style={{ minHeight: nodeHeight }}
        >
            <div className="px-3 py-2 border-b border-border">
                <div className="flex justify-between items-center gap-2">
                    <button type="button" className="truncate font-semibold text-sm nodrag hover:text-primary"
                        title={nodeName} data-node-action onClick={() => onInspectNode(node)}>{nodeName}</button>
                    {podError
                        ? <button type="button" className="shrink-0 text-xs text-primary nodrag" data-node-action
                            title={podError} onClick={() => onRetry(nodeName)}>Pods unavailable · Retry</button>
                        : <span className="text-xs shrink-0">{count != null ? `${count} ${count === 1 ? 'pod' : 'pods'}`
                            : zoomLevel === 'far' ? 'Zoom for pods' : 'Loading pods…'}</span>}
                </div>
                <div className="topology-conditions">
                    <span className={isReady ? 'text-green-400' : 'text-red-400'}>{isReady ? 'Ready' : 'NotReady'}</span>
                    {isUnschedulable && <span className="text-yellow-400">Cordoned</span>}
                    {alerts.map(issue => <span className="text-red-400" key={issue.type}>{issue.type}</span>)}
                    {taintCount > 0 && <span>{taintCount} taint{taintCount > 1 ? 's' : ''}</span>}
                    {zone && <span className="truncate" title={zone}>{zone}</span>}
                </div>
                <div className="topology-readings">
                    <span>CPU</span><NodeMetricBars m={metrics} available={metricsAvailable} kind="cpu" />
                    <span>Memory</span><NodeMetricBars m={metrics} available={metricsAvailable} kind="memory" />
                </div>
            </div>

            {/* Pod grid (medium + close zoom) */}
            {zoomLevel !== 'far' && podCount > 0 && (
                <div className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                        {visiblePods.map((pod: any) => (
                            <PodSquare
                                key={pod.metadata?.uid}
                                pod={pod}
                                zoomLevel={zoomLevel}
                                colorMode={colorMode}
                                resourceMaxes={resourceMaxes}
                                podMetrics={podMetrics}
                                isDimmed={dimmedNamespaces.has(pod.metadata?.namespace || 'default')}
                                onInspect={data.onInspect}
                                onActions={data.onActions}
                                onHover={onPodHover}
                                onHoverEnd={onPodHoverEnd}
                            />
                        ))}
                        {hiddenCount > 0 && (
                            <button
                                className="flex items-center justify-center text-[10px] text-blue-400 hover:text-blue-300 px-1 cursor-pointer"
                                data-node-action
                                onClick={(e) => { e.stopPropagation(); setExpanded(true); }}
                            >
                                +{hiddenCount}
                            </button>
                        )}
                        {expanded && podCount > maxVisible && (
                            <button
                                className="flex items-center justify-center text-[10px] text-gray-500 hover:text-gray-400 px-1 cursor-pointer"
                                data-node-action
                                onClick={(e) => { e.stopPropagation(); setExpanded(false); }}
                            >
                                show less
                            </button>
                        )}
                    </div>

                    {zoomLevel === 'close' && namespaceStats.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-2 pt-1.5 border-t border-border">
                            {namespaceStats.map(([ns, count]) => {
                                const isDimmed = dimmedNamespaces.has(ns);
                                return (
                                    <button
                                        key={ns}
                                        className="flex max-w-full items-center gap-1 text-[11px] rounded px-0.5 transition-opacity hover:opacity-80"
                                        aria-pressed={isDimmed}
                                        title={isDimmed ? `Restore ${ns}` : `Dim ${ns}`}
                                        style={{
                                            color: isDimmed ? 'var(--workspace-muted)' : 'var(--workspace-ink)',
                                            textDecoration: isDimmed ? 'line-through' : 'none',
                                        }}
                                        data-ns-toggle={ns}
                                        onClick={(e) => { e.stopPropagation(); onNamespaceToggle(ns); }}
                                    >
                                        <span
                                            className="inline-block w-1.5 h-1.5 rounded-full"
                                            style={{
                                                backgroundColor: getNamespaceColor(ns),
                                                opacity: isDimmed ? 0.3 : 1,
                                            }}
                                        />
                                        <span className="truncate">{ns}</span> ({count})
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}, areNodePropsEqual);

export default TopologyNodeComponent;
