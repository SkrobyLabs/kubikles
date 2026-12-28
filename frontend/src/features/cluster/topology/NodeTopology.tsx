import React, { useMemo, useState, useCallback, useRef, useEffect } from 'react';
import {
    ReactFlow,
    ReactFlowProvider,
    Controls,
    ControlButton,
    useStore,
    Background,
    MiniMap,
    useOnViewportChange,
    useReactFlow,
    applyNodeChanges,
} from '@xyflow/react';
import type { NodeChange } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './topology.css';
import { usePodMetrics } from '~/hooks/usePodMetrics';
import { useK8s } from '~/context';
import { useCompletionPolling } from '~/hooks/useCompletionPolling';
import { getPodStatus } from '~/utils/k8s-helpers';
import TopologyNodeComponent from './TopologyNodeComponent';
import {
    getZoomLevel,
    computeGridPositions,
    computeResourceMaxes,
    cardHeight,
    getPodSquareColor,
    getPodResourceRequests,
    getNamespaceColor,
    formatCpuMillis,
    formatMemBytes,
    ZoomLevel,
    ColorMode,
    PodMetricsMap,
} from './topologyUtils';
import PodDetails from '~/components/shared/PodDetails';
import { useUI } from '~/context';
import { useMenuActions, useMenuOpen, useMenuPlacement } from '~/context/MenuContext';
import RowActions from '~/components/shared/RowActions';
import { usePodEviction } from '~/components/shared/inspection/usePodEviction';
import { isEvictablePod } from '../../workloads/pods/evictable';
import { ListPodsForNode } from 'wailsjs/go/app/App';
import { useResourceWatcher } from '~/hooks/useResourceWatcher';
import { CubeIcon } from '@heroicons/react/24/outline';

interface NodeTopologyProps {
    isVisible: boolean;
    nodes: any[];
    nodesLoading: boolean;
    filtered: boolean;
    metrics: Record<string, any>;
    metricsAvailable: boolean | null;
    nodeActions: any;
}

const nodeTypes = { topologyNode: TopologyNodeComponent };

// ---------------------------------------------------------------------------
// Status legend items
// ---------------------------------------------------------------------------
const STATUS_LEGEND = [
    ['Running', '#22c55e'],
    ['Pending', '#f59e0b'],
    ['Failed', '#ef4444'],
    ['CrashLoop', '#f97316'],
    ['Terminating', '#6b7280'],
] as const;

const RESOURCE_LEGEND = [
    ['Top', '#ef4444'],
    ['High', '#f59e0b'],
    ['Moderate', '#22c55e'],
    ['Low', '#3b82f6'],
    ['No requests', '#6b7280'],
] as const;

/** Check if click target is an interactive element inside a node (namespace toggle, expand button) */
function isNodeInteractive(target: EventTarget | null): boolean {
    let el = target as HTMLElement | null;
    while (el) {
        if (el.dataset?.nsToggle !== undefined || el.dataset?.nodeAction !== undefined) return true;
        if (el.dataset?.nodeName !== undefined) return false;
        el = el.parentElement;
    }
    return false;
}

// ---------------------------------------------------------------------------
// Inner component — must be inside ReactFlowProvider for useOnViewportChange
// ---------------------------------------------------------------------------
/** Viewport margin (in flow coords) for pre-fetching slightly off-screen nodes */
const VIEWPORT_MARGIN = 200;

/** Minimum interval (ms) between React Flow display node syncs. */
const TOPOLOGY_REDRAW_INTERVAL_MS = 1000;

function ZoomReset() {
    const zoom = useStore(state => state.transform[2]);
    const flow = useReactFlow();
    return <ControlButton title="Actual size" aria-label="Actual size" className="topology-reset" onClick={() => flow.zoomTo(1)}>
        {Math.round(100 * zoom)}%
    </ControlButton>;
}

function TopologyCanvas({
    rfNodes,
    filtered,
    onNodeClick,
    onPaneClick,
    onVisibleNodesChange,
}: {
    rfNodes: any[];
    filtered: boolean;
    onNodeClick: (event: React.MouseEvent, rfNode: any) => void;
    onPaneClick: () => void;
    onVisibleNodesChange: (updater: Set<string> | ((prev: Set<string>) => Set<string>)) => void;
}) {
    const [zoomLevel, setZoomLevel] = useState<ZoomLevel>('medium');
    const zoomRef = useRef<ZoomLevel>('medium');
    const reactFlowInstance = useReactFlow();
    const containerW = useStore(state => state.width);
    const containerH = useStore(state => state.height);

    // Track user-dragged positions so they survive data/zoom updates
    const draggedPositions = useRef<Map<string, { x: number; y: number }>>(new Map());
    // Pause upstream syncs while any node is being dragged
    const isDragging = useRef(false);

    // State-based nodes for real-time drag preview
    const [displayNodes, setDisplayNodes] = useState<any[]>([]);

    // -----------------------------------------------------------------------
    // Throttled sync: rfNodes/zoomLevel → displayNodes (max once per TOPOLOGY_REDRAW_INTERVAL_MS).
    // Leading-edge: first change syncs immediately, subsequent changes within
    // the interval are picked up when the cooldown timer fires.
    // Paused while dragging — deferred sync happens on drag end.
    // -----------------------------------------------------------------------
    const pendingSync = useRef(false);
    const latestRfNodesRef = useRef(rfNodes);
    latestRfNodesRef.current = rfNodes;
    const latestZoomLevelRef = useRef(zoomLevel);
    latestZoomLevelRef.current = zoomLevel;
    const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastSyncTimeRef = useRef(0);

    const positionCards = useCallback((cards: any[]) => {
        const grid = computeGridPositions(
            cards.map(n => n.data.podsLoaded ? n.data.pods.length : n.data.metrics?.podCount ?? 36),
            cards.map(n => n.measured?.height ?? 0),
        );
        return cards.map((n, i) => {
            const position = draggedPositions.current.get(n.id) ?? grid[i];
            if (n.dragging || (n.position?.x === position.x && n.position.y === position.y)) return n;
            return { ...n, position };
        });
    }, []);

    const buildDisplayNodes = useCallback((previous: any[]) => {
        const nodes = latestRfNodesRef.current;
        const zl = latestZoomLevelRef.current;
        // Keep measured sizes across refreshes. React Flow only reports changes.
        const sizes = new Map(previous.map(n => [n.id, n.measured]));
        return positionCards(nodes.map((n: any) => {
            const count = n.data.podsLoaded ? n.data.pods.length : n.data.metrics?.podCount ?? 0;
            return {
                ...n,
                measured: sizes.get(n.id),
                data: { ...n.data, zoomLevel: zl },
                style: { ...n.style, minHeight: cardHeight(count, zl) },
            };
        }));
    }, [positionCards]);

    const flushSync = useCallback(() => {
        syncTimerRef.current = null;
        lastSyncTimeRef.current = Date.now();
        if (isDragging.current) {
            pendingSync.current = true;
            return;
        }
        setDisplayNodes(buildDisplayNodes);
    }, [buildDisplayNodes]);

    // Schedule or execute sync whenever rfNodes or zoomLevel change
    useEffect(() => {
        if (isDragging.current) {
            pendingSync.current = true;
            return;
        }
        const elapsed = Date.now() - lastSyncTimeRef.current;
        if (elapsed >= TOPOLOGY_REDRAW_INTERVAL_MS) {
            // Enough time since last sync — sync immediately
            flushSync();
        } else if (!syncTimerRef.current) {
            // Schedule trailing sync for remaining cooldown
            syncTimerRef.current = setTimeout(flushSync, TOPOLOGY_REDRAW_INTERVAL_MS - elapsed);
        }
        // If timer already running, it will pick up latest data via refs
    }, [rfNodes, zoomLevel, flushSync]);

    // Cleanup timer on unmount
    useEffect(() => {
        return () => {
            if (syncTimerRef.current) {
                clearTimeout(syncTimerRef.current);
                syncTimerRef.current = null;
            }
        };
    }, []);

    // Stable ref for the callback so we don't re-create the viewport handler
    const onVisibleNodesChangeRef = useRef(onVisibleNodesChange);
    onVisibleNodesChangeRef.current = onVisibleNodesChange;
    const rfNodesForVisRef = useRef(displayNodes);
    rfNodesForVisRef.current = displayNodes;

    // Compute visible nodes from viewport bounds.
    // Uses functional state updater to avoid unnecessary re-renders when the set content is unchanged.
    const computeVisibleNodes = useCallback(() => {
        const currentRfNodes = rfNodesForVisRef.current;
        const level = zoomRef.current;
        // At far zoom pods aren't rendered — no need to fetch
        if (level === 'far') {
            onVisibleNodesChangeRef.current((prev: Set<string>) => prev.size === 0 ? prev : new Set());
            return;
        }
        const viewport = reactFlowInstance.getViewport();
        const { x, y, zoom } = viewport;
        // Topology can be open in several cluster tabs with different dock widths.
        if (!containerW || !containerH) return;
        // Convert screen bounds to flow coordinates
        const left = -x / zoom - VIEWPORT_MARGIN;
        const top_ = -y / zoom - VIEWPORT_MARGIN;
        const right = (-x + containerW) / zoom + VIEWPORT_MARGIN;
        const bottom = (-y + containerH) / zoom + VIEWPORT_MARGIN;

        const visible = new Set<string>();
        for (const node of currentRfNodes) {
            const pos = draggedPositions.current.get(node.id) || node.position;
            const w = node.style?.width || 280;
            const h = node.measured?.height || node.style.minHeight;
            // Check if node rect overlaps viewport rect
            if (pos.x + w >= left && pos.x <= right && pos.y + h >= top_ && pos.y <= bottom) {
                if (node.data?.nodeName) visible.add(node.data.nodeName);
            }
        }
        // Only update state if set content actually changed
        onVisibleNodesChangeRef.current((prev: Set<string>) => {
            if (prev.size === visible.size && [...prev].every((n) => visible.has(n))) return prev;
            return visible;
        });
    }, [reactFlowInstance, containerW, containerH]);

    useOnViewportChange({
        onEnd: useCallback((viewport: any) => {
            const level = getZoomLevel(viewport.zoom);
            if (level !== zoomRef.current) {
                zoomRef.current = level;
                setZoomLevel(level);
            }
            // Always recompute visible nodes on viewport change
            computeVisibleNodes();
        }, [computeVisibleNodes]),
    });

    // Recompute when members or row positions change, not on every metrics tick.
    const nodeListKey = displayNodes.map(n => `${n.id}:${n.position.y}:${n.measured?.height}`).join(',');
    useEffect(() => {
        computeVisibleNodes();
    }, [nodeListKey, computeVisibleNodes]);

    // Keep a filtered result in view even if the previous map was panned
    // away. Data refreshes and sorting must leave manual pan and zoom intact.
    const filteredKey = filtered ? displayNodes.map(n => n.id).sort().join(',') : '';
    const lastFilter = useRef(filteredKey);
    useEffect(() => {
        if (lastFilter.current === filteredKey || displayNodes.length !== rfNodes.length) return;
        lastFilter.current = filteredKey;
        void reactFlowInstance.fitView({ padding: 0.12, maxZoom: 1.3 });
    }, [filteredKey, reactFlowInstance, displayNodes.length, rfNodes.length]);

    // Handle all node changes (position during drag, selection, etc.)
    const handleNodesChange = useCallback((changes: NodeChange[]) => {
        const resized = changes.some(change => change.type === 'dimensions');
        setDisplayNodes(prev => {
            const next = applyNodeChanges(changes, prev);
            return resized ? positionCards(next) : next;
        });

        for (const change of changes) {
            if (change.type === 'position') {
                if (change.dragging) {
                    isDragging.current = true;
                } else {
                    // Drag ended — persist position and flush deferred sync immediately
                    isDragging.current = false;
                    if (change.position) {
                        draggedPositions.current.set(change.id, { x: change.position.x, y: change.position.y });
                    }
                    if (pendingSync.current) {
                        pendingSync.current = false;
                        lastSyncTimeRef.current = Date.now();
                        setDisplayNodes(buildDisplayNodes);
                    }
                }
            }
        }
    }, [buildDisplayNodes, positionCards]);

    return (
        <ReactFlow
            nodes={displayNodes}
            edges={[]}
            nodeTypes={nodeTypes}
            onNodesChange={handleNodesChange}
            fitView
            fitViewOptions={{ padding: 0.12, maxZoom: 1.3 }}
            minZoom={0.1}
            maxZoom={2}
            panOnScroll
            nodesConnectable={false}
            nodesDraggable
            elementsSelectable={false}
            onNodeClick={onNodeClick}
            onPaneClick={onPaneClick}
            onMoveStart={onPaneClick}
            proOptions={{ hideAttribution: true }}
        >
            <Controls orientation="horizontal" fitViewOptions={{ padding: 0.12, maxZoom: 1.3 }}>
                <ZoomReset />
            </Controls>
            <Background color="var(--color-border)" gap={16} />
            <MiniMap pannable zoomable ariaLabel="Node overview"
                style={containerW < 480 ? { width: 86, height: 56 } : { width: 126, height: 86 }}
                nodeColor={(n) => {
                    const data = n.data as any;
                    if (!data?.isReady) return '#ef4444';
                    if (data?.isUnschedulable) return '#f59e0b';
                    return 'var(--workspace-muted)';
                }}
                maskColor="color-mix(in srgb, var(--color-background) 76%, transparent)"
            />
        </ReactFlow>
    );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function NodeTopology({
    isVisible,
    nodes,
    nodesLoading,
    filtered,
    metrics,
    metricsAvailable,
    nodeActions,
}: NodeTopologyProps) {
    const { currentContext, lastRefresh } = useK8s();
    const { openTab } = useUI();
    const reviewEviction = usePodEviction();

    const [colorMode, setColorMode] = useState<ColorMode>('status');
    const [dimmedNamespaces, setDimmedNamespaces] = useState<Set<string>>(new Set());

    const handleNamespaceToggle = useCallback((ns: string) => {
        setDimmedNamespaces((prev) => {
            const next = new Set(prev);
            if (next.has(ns)) next.delete(ns);
            else next.add(ns);
            return next;
        });
    }, []);

    // -----------------------------------------------------------------------
    // Viewport-aware per-node pod fetching
    // -----------------------------------------------------------------------
    const [podsByNode, setPodsByNode] = useState<Map<string, any[]>>(new Map());
    const [visibleNodeNames, setVisibleNodeNames] = useState<Set<string>>(new Set());
    const fetchingRef = useRef(new Set<string>());
    const [podErrors, setPodErrors] = useState(new Map<string, string>());
    const podsByNodeRef = useRef(podsByNode);
    podsByNodeRef.current = podsByNode;

    // A refresh replaces the set itself. A late response from the previous
    // generation must never fill a new cache or clear a new request.
    useEffect(() => {
        const pending = new Set<string>();
        fetchingRef.current = pending;
        podsByNodeRef.current = new Map();
        setPodsByNode(podsByNodeRef.current);
        setPodErrors(new Map());
        return () => { fetchingRef.current = new Set(); };
    }, [currentContext, lastRefresh]);

    const loadPods = useCallback(async (name: string) => {
        const pending = fetchingRef.current;
        if (pending.has(name)) return;
        pending.add(name);
        setPodErrors(prev => {
            if (!prev.has(name)) return prev;
            const next = new Map(prev);
            next.delete(name);
            return next;
        });
        try {
            const pods = await ListPodsForNode(name);
            if (pending !== fetchingRef.current) return;
            const filtered = (pods || []).filter((pod: any) => pod.status?.phase !== 'Succeeded');
            setPodsByNode(prev => new Map(prev).set(name, filtered));
        } catch (error) {
            if (pending !== fetchingRef.current) return;
            setPodsByNode(prev => {
                if (!prev.has(name)) return prev;
                const next = new Map(prev);
                next.delete(name);
                return next;
            });
            setPodErrors(prev => new Map(prev).set(name, String(error)));
        } finally {
            pending.delete(name);
        }
    }, []);

    useEffect(() => {
        if (!currentContext || !isVisible) return;
        for (const name of visibleNodeNames) {
            if (!podsByNodeRef.current.has(name)) void loadPods(name);
        }
    }, [visibleNodeNames, currentContext, isVisible, lastRefresh, loadPods]);

    useCompletionPolling(isVisible && !!currentContext, async () => {
        await Promise.all(Array.from(visibleNodeNames, loadPods));
    }, [currentContext, visibleNodeNames, loadPods]);

    // -----------------------------------------------------------------------
    // Live pod watcher — keeps podsByNode in sync with evictions, restarts, etc.
    // -----------------------------------------------------------------------
    const handlePodEvent = useCallback((event: any) => {
        const { type, resource: pod } = event;
        const uid = pod?.metadata?.uid;
        if (!uid) return;

        const nodeName: string = pod.spec?.nodeName || '';
        const isSucceeded = pod.status?.phase === 'Succeeded';

        setPodsByNode((prev) => {
            // DELETED or transitioned to Succeeded — remove from whichever node has it
            if (type === 'DELETED' || isSucceeded) {
                for (const [node, pods] of prev) {
                    const idx = pods.findIndex((p: any) => p.metadata?.uid === uid);
                    if (idx !== -1) {
                        const next = new Map(prev);
                        const updated = pods.slice();
                        updated.splice(idx, 1);
                        next.set(node, updated);
                        return next;
                    }
                }
                return prev;
            }

            // ADDED — insert into the node's list if we've loaded that node
            if (type === 'ADDED') {
                if (!nodeName || !prev.has(nodeName)) return prev;
                const existing = prev.get(nodeName)!;
                if (existing.some((p: any) => p.metadata?.uid === uid)) return prev;
                const next = new Map(prev);
                next.set(nodeName, [...existing, pod]);
                return next;
            }

            // MODIFIED — update in place (or move if node changed)
            for (const [node, pods] of prev) {
                const idx = pods.findIndex((p: any) => p.metadata?.uid === uid);
                if (idx !== -1) {
                    const next = new Map(prev);
                    if (node === nodeName) {
                        // Same node — replace
                        const updated = pods.slice();
                        updated[idx] = pod;
                        next.set(node, updated);
                    } else {
                        // Remove from old node
                        const updated = pods.slice();
                        updated.splice(idx, 1);
                        next.set(node, updated);
                        // Add to new node if loaded
                        if (nodeName && prev.has(nodeName)) {
                            next.set(nodeName, [...(next.get(nodeName) || []), pod]);
                        }
                    }
                    return next;
                }
            }
            // Not found anywhere — add if node is loaded (late MODIFIED before ADDED)
            if (nodeName && prev.has(nodeName) && !pod.metadata?.deletionTimestamp) {
                const next = new Map(prev);
                next.set(nodeName, [...(prev.get(nodeName) || []), pod]);
                return next;
            }
            return prev;
        });
    }, []);

    useResourceWatcher('pods', '', handlePodEvent, Boolean(currentContext && isVisible));

    // Fetch pod metrics for committed resource values (polls every 30s)
    const hasPods = podsByNode.size > 0;
    const { metrics: podMetricsRaw, available: podMetricsAvailable } = usePodMetrics(isVisible, hasPods);
    const podMetrics: PodMetricsMap | undefined = podMetricsAvailable ? podMetricsRaw : undefined;

    // Max committed resource values per node for relative coloring
    const resourceMaxesByNode = useMemo(() => {
        const map = new Map<string, { maxCpu: number; maxMem: number }>();
        for (const [nodeName, pods] of podsByNode) {
            map.set(nodeName, computeResourceMaxes(pods, colorMode === 'resource' ? podMetrics : undefined));
        }
        return map;
    }, [podsByNode, podMetrics, colorMode]);

    // Re-resolve the exact pod when the watcher refreshes an open action menu.
    const podByUid = useMemo(() => {
        const map = new Map<string, any>();
        for (const [, pods] of podsByNode) {
            for (const pod of pods) {
                const uid = pod.metadata?.uid;
                if (uid) map.set(uid, pod);
            }
        }
        return map;
    }, [podsByNode]);

    // -----------------------------------------------------------------------
    // Imperative tooltip — zero re-renders
    // -----------------------------------------------------------------------
    const tooltipRef = useRef<HTMLDivElement>(null);
    const ttNameRef = useRef<HTMLElement>(null);
    const ttNsDotRef = useRef<HTMLSpanElement>(null);
    const ttNsRef = useRef<HTMLSpanElement>(null);
    const ttStatusRef = useRef<HTMLSpanElement>(null);
    const ttResourcesRef = useRef<HTMLTableSectionElement>(null);

    const showPodTooltip = useCallback((e: React.MouseEvent | React.FocusEvent, pod: any) => {
        const tip = tooltipRef.current;
        if (!tip) return;
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        tip.style.display = 'block';

        const name = pod.metadata?.name || '';
        const ns = pod.metadata?.namespace || '';
        const status = getPodStatus(pod);

        if (ttNameRef.current) ttNameRef.current.textContent = name;
        if (ttNsRef.current) ttNsRef.current.textContent = ns;
        if (ttNsDotRef.current) ttNsDotRef.current.style.backgroundColor = getNamespaceColor(ns);
        if (ttStatusRef.current) {
            ttStatusRef.current.textContent = status;
            ttStatusRef.current.style.setProperty('--pod-status', getPodSquareColor(pod, 'status'));
        }
        if (ttResourcesRef.current) {
            const { cpuMillis, memBytes } = getPodResourceRequests(pod);
            const metric = podMetricsRef.current?.[`${ns}/${name}`];
            const [requests, usage, commitment] = ttResourcesRef.current.rows;
            setReading(requests, cpuMillis, memBytes);
            setReading(usage, metric?.cpuUsage, metric?.memoryUsage, 'Not reported');
            setReading(commitment, metric?.cpuCommitted, metric?.memCommitted, 'Using requests only');
        }
        const box = tip.getBoundingClientRect();
        const scale = box.width / (tip.offsetWidth || 1) || 1;
        const above = rect.top >= box.height + 12;
        const x = Math.max(8, Math.min(window.innerWidth - box.width - 8, rect.left + rect.width / 2 - box.width / 2));
        const y = above ? rect.top - box.height - 6 : Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - box.height - 8));
        tip.style.left = `${x / scale}px`;
        tip.style.top = `${y / scale}px`;
    }, []);

    const hidePodTooltip = useCallback(() => {
        const tip = tooltipRef.current;
        if (tip) tip.style.display = 'none';
    }, []);

    // -----------------------------------------------------------------------
    // Use the same keyboard and placement behavior as table actions. Only
    // one menu subscribes to the store, even with thousands of pod squares.
    // -----------------------------------------------------------------------
    const menuId = React.useId();
    const menu = useMenuActions();
    const menuOpen = useMenuOpen(menuId);
    const menuPosition = useMenuPlacement(menuOpen);
    const [target, setTarget] = useState<{ uid: string; anchor: HTMLElement }>();
    const menuPod = menuOpen && target ? podByUid.get(target.uid) : null;
    const hidePopover = useCallback(() => {
        menu.setActiveMenuId(active => active === menuId ? null : active);
        setTarget(undefined);
    }, [menuId, menu]);
    const showPodMenu = useCallback((pod: any, anchor: HTMLElement) => {
        hidePodTooltip();
        setTarget({ uid: pod.metadata.uid, anchor });
        menu.changeMenu(true, menuId, anchor, 192, 126);
    }, [hidePodTooltip, menu, menuId]);
    useEffect(() => {
        if (target && (!menuPod || !isVisible || !target.anchor.isConnected)) hidePopover();
    }, [target, menuPod, hidePopover, isVisible]);
    useEffect(() => () => menu.setActiveMenuId(active => active === menuId ? null : active), [menu, menuId]);

    const openPodDetails = useCallback((pod: any) => {
        const name = pod.metadata?.name;
        const tabId = `details-pod-${currentContext}-${pod.metadata?.namespace}/${name}`;
        openTab({
            id: tabId,
            title: name,
            icon: CubeIcon,
            content: <PodDetails pod={pod} tabContext={currentContext} />,
            resourceMeta: { kind: 'Pod', name, namespace: pod.metadata?.namespace, uid: pod.metadata?.uid },
        });
    }, [currentContext, openTab]);

    const showNodeDetailsRef = useRef(nodeActions.handleShowDetails);
    showNodeDetailsRef.current = nodeActions.handleShowDetails;
    const podMetricsRef = useRef(podMetrics);
    podMetricsRef.current = podMetrics;

    const handleRFNodeClick = useCallback((event: React.MouseEvent, rfNode: any) => {
        if (isNodeInteractive(event.target)) return;
        hidePodTooltip();
        hidePopover();
        if (rfNode.data?.node) showNodeDetailsRef.current(rfNode.data.node);
    }, [hidePodTooltip, hidePopover]);

    // -----------------------------------------------------------------------
    // Build React Flow nodes
    // -----------------------------------------------------------------------
    const inspectNode = useCallback((node: any) => showNodeDetailsRef.current(node), []);
    const rfNodes = useMemo(() => {
        if (!nodes || nodes.length === 0) return [];
        return nodes.map((node: any) => {
            const name = node.metadata?.name || '';
            const conditions = node.status?.conditions || [];
            const readyCondition = conditions.find((c: any) => c.type === 'Ready');
            const isReady = readyCondition?.status === 'True';
            const isUnschedulable = node.spec?.unschedulable === true;
            const taintCount = (node.spec?.taints || []).length;
            const nodePods = podsByNode.get(name) || [];
            const nodeMetrics = metrics[name] || null;

            return {
                id: `node-${name}`,
                type: 'topologyNode' as const,
                data: {
                    nodeName: name,
                    podError: podErrors.get(name),
                    podsLoaded: podsByNode.has(name),
                    onRetry: loadPods,
                    onInspectNode: inspectNode,
                    node,
                    pods: nodePods,
                    metrics: nodeMetrics,
                    metricsAvailable,
                    zoomLevel: 'medium' as ZoomLevel,
                    colorMode,
                    resourceMaxes: resourceMaxesByNode.get(name) || { maxCpu: 0, maxMem: 0 },
                    podMetrics,
                    isReady,
                    isUnschedulable,
                    taintCount,
                    dimmedNamespaces,
                    onInspect: openPodDetails,
                    onActions: showPodMenu,
                    onPodHover: showPodTooltip,
                    onPodHoverEnd: hidePodTooltip,
                    onNamespaceToggle: handleNamespaceToggle,
                },
                style: { width: 280 },
            };
        });
    }, [nodes, podsByNode, podErrors, loadPods, inspectNode, metrics, metricsAvailable, colorMode, resourceMaxesByNode, podMetrics, dimmedNamespaces, openPodDetails, showPodMenu, showPodTooltip, hidePodTooltip, handleNamespaceToggle]);

    // -----------------------------------------------------------------------
    // Render
    // -----------------------------------------------------------------------
    if (nodesLoading && nodes.length === 0) {
        return (
            <div className="flex items-center justify-center h-full bg-background">
                <div className="text-gray-400">Loading nodes...</div>
            </div>
        );
    }

    if (nodes.length === 0) {
        return (
            <div className="flex items-center justify-center h-full bg-background">
                <div className="text-gray-400">{filtered ? 'No nodes match the current filters' : 'No nodes found'}</div>
            </div>
        );
    }

    const legendItems = colorMode === 'status' ? STATUS_LEGEND : RESOURCE_LEGEND;

    return (
        <div className="node-topology">
            <div className="topology-tools">
                <div className="workspace-segment" role="group" aria-label="Color pods by">
                    {([
                        ['status', 'Status', 'Pod readiness and status'],
                        ['cpu', 'CPU requests', 'Compare requested CPU relative to the largest request on each node'],
                        ['memory', 'Memory requests', 'Compare requested memory relative to the largest request on each node'],
                        ['resource', 'Commitment', 'Larger of request and observed usage, relative to other pods on the node'],
                    ] as const).map(([mode, label, hint]) => (
                        <button type="button" key={mode} aria-pressed={colorMode === mode} onClick={() => setColorMode(mode)} title={hint}>
                            {label}
                        </button>
                    ))}
                </div>
                <div className="topology-legend">
                    {colorMode !== 'status' && <strong>Relative to each node’s largest pod</strong>}
                    {legendItems.map(([label, color]) => (
                        <span key={label}><i style={{ backgroundColor: color }} />{label}</span>
                    ))}
                </div>
                {dimmedNamespaces.size > 0 && (
                    <button type="button" className="text-xs text-primary" onClick={() => setDimmedNamespaces(new Set())}>
                        Restore {dimmedNamespaces.size} dimmed
                    </button>
                )}
            </div>
            <div className="topology-canvas">
                <ReactFlowProvider>
                    <TopologyCanvas filtered={filtered} rfNodes={rfNodes} onNodeClick={handleRFNodeClick} onPaneClick={hidePopover} onVisibleNodesChange={setVisibleNodeNames} />
                </ReactFlowProvider>
            </div>

            {/* Imperative tooltip — positioned fixed, outside React Flow */}
            <div
                ref={tooltipRef} role="tooltip" id="topology-pod-tip"
                className="topology-pod-tip" style={{ display: 'none' }}
            >
                <strong ref={ttNameRef} />
                <div className="topology-pod-meta">
                    <span ref={ttNsDotRef} className="topology-dot" />
                    <span ref={ttNsRef} />
                    <span ref={ttStatusRef} className="topology-pod-status" />
                </div>
                <table>
                    <thead><tr><th /><th>CPU</th><th>Memory</th></tr></thead>
                    <tbody ref={ttResourcesRef}>
                        {['Requested', 'Usage', 'Committed'].map(label =>
                            <tr key={label}><th scope="row">{label}</th><td /><td /></tr>)}
                    </tbody>
                </table>
            </div>

            {menuPod && target && <RowActions
                anchor={target.anchor} name={menuPod.metadata.name} namespace={menuPod.metadata.namespace}
                isOpen={menuOpen} menuPosition={menuPosition} onOpenChange={hidePopover}>
                <div className="px-3 py-2 text-xs text-gray-400 border-b border-border break-all">
                    {menuPod.metadata.namespace}/{menuPod.metadata.name}
                </div>
                <button className="w-full px-3 py-2 text-left text-sm hover:bg-surface-hover"
                    onClick={() => { hidePopover(); openPodDetails(menuPod); }}>View details</button>
                {isEvictablePod(menuPod) && <button className="w-full px-3 py-2 text-left text-sm text-red-400 hover:bg-surface-hover"
                    onClick={() => { hidePopover(); void reviewEviction(menuPod); }}>Evict pod…</button>}
            </RowActions>}
        </div>
    );
}

function setReading(row: HTMLTableRowElement, cpu?: number, memory?: number, missing = '—') {
    const [, cpuCell, memoryCell] = row.cells;
    const empty = cpu == null && memory == null;
    cpuCell.colSpan = empty ? 2 : 1;
    cpuCell.textContent = empty ? missing : cpu == null ? '—' : formatCpuMillis(cpu);
    memoryCell.hidden = empty;
    memoryCell.textContent = memory == null ? '—' : formatMemBytes(memory);
}
