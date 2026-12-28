import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import './logViewer.css';
import { PinObservation, useEvidence, utcTime, type Observation } from '~/components/layout/Evidence';
import { intentKey, useLinkIntent, useTabLink } from '~/lib/links/openers';
import { Virtuoso } from 'react-virtuoso';
import { GetAllPodLogs, SavePodLogs, SaveLogsBundle } from 'wailsjs/go/app/App';
import { useK8s, useConfig } from '~/context';
import {
    ArrowDownTrayIcon,
    ArchiveBoxArrowDownIcon,
    ClockIcon,
    Bars3BottomLeftIcon,
    BackwardIcon,
    ChevronDoubleUpIcon,
    ChevronDoubleDownIcon,
    CalendarIcon,
    ExclamationTriangleIcon,
    ArrowPathIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    XMarkIcon,
    FunnelIcon,
    MinusIcon,
    PlusIcon,
    ArrowsPointingOutIcon,
    BugAntIcon
} from '@heroicons/react/24/outline';

import SearchSelect from '../SearchSelect';
import Tooltip from '../Tooltip';

import { useLogStream, ALL_CONTAINERS, ALL_PODS } from './useLogStream';
import { LogDisplayControls, LogFieldFilter } from './LogDisplayControls';
import { LogGrid } from './LogGrid';
import { LogInspector } from './LogInspector';
import { LogRow } from './LogRow';
import { useLogDisplay } from './useLogDisplay';
import { useLogSelection } from './useLogSelection';
import { useLogSearch } from './useLogSearch';
import { isListCovered, isListShown, watchListReady } from './listReady';
import { SkipIndicator, Spinner } from './LogLine';
import { useTabActive } from './TabActiveContext';
import { createFollowPin, followKeyDirection } from './followPin';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { requestFrameOrTimeout, type FrameHandle } from '~/utils/frame';
import { TimePickerModal } from './TimePickerModal';
import LogClock from './LogClock';
import { logsToVisibleString, logsToDebugString, stripAnsiCodes } from './logUtils';
import { GetAllContainersLogsAll, GetAllPodsLogsAll } from 'wailsjs/go/app/App';

// Virtuoso header/footer are module-level so they keep their identity across renders
// (inline components would remount on every update); data arrives through `context`.
interface LogListContext { loadingBefore: boolean; hasMoreBefore: boolean; loadingAfter: boolean; trimmedCount: number }

const LogListHeader = ({ context }: { context?: LogListContext }) => {
    if (!context) return null;
    return (
        <>
            {context.loadingBefore && (
                <div className="flex items-center justify-center py-2 text-gray-500">
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary mr-2"></div>
                    Loading older logs...
                </div>
            )}
            {context.trimmedCount > 0 && !context.loadingBefore && (
                <div className="flex items-center justify-center py-1 text-amber-500/80 text-xs">
                    {context.trimmedCount.toLocaleString()} earlier lines were dropped to keep the live view fast. Scroll up to load them again.
                </div>
            )}
            {!context.hasMoreBefore && !context.loadingBefore && (
                <div className="flex items-center justify-center py-1 text-gray-600 text-xs">
                    — You are at the top —
                </div>
            )}
        </>
    );
};

// The spacer keeps the last line clear of the horizontal scrollbar: with unwrapped lines the bar
// takes its height out of the viewport, and scrolling to the end stops that much short.
const LogListFooter = ({ context }: { context?: LogListContext }) => (
    <>
        {context?.loadingAfter && (
            <div className="flex items-center justify-center py-2 text-gray-500">
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary mr-2"></div>
                Loading newer logs...
            </div>
        )}
        <div className="h-2" aria-hidden="true" />
    </>
);

const LOG_LIST_COMPONENTS = { Header: LogListHeader, Footer: LogListFooter };
const LOG_LIST_STYLE = { height: '100%' };
const LOG_LIST_VIEWPORT = { top: 0, bottom: 0 };

const EMPTY_NAMES: string[] = [];
const EMPTY_CONTAINERS: Record<string, string[]> = {};

export default function LogViewer({
    namespace: initialNamespace,
    pod: initialPod,
    containers: initialContainers = EMPTY_NAMES,
    siblingPods: initialSiblingPods = EMPTY_NAMES,
    podContainerMap: initialPodContainerMap = EMPTY_CONTAINERS,
    ownerName: initialOwnerName = '',
    layoutWorkload,
    podCreationTime: initialPodCreationTime = '',
    resolveFreshPods,
    previous = false, initialReference, podUID,
    tabContext = '',
    isActive: isActiveProp
}: { namespace: any; pod: any; containers?: any; siblingPods?: any; podContainerMap?: any; ownerName?: any; layoutWorkload?: string; podCreationTime?: any; resolveFreshPods?: any; previous?: boolean; initialReference?: number; podUID?: string; tabContext?: any; isActive?: boolean }) {
    const tabActive = useTabActive();
    const isActive = isActiveProp ?? tabActive;
    const { currentContext, connectionMode, lastRefresh } = useK8s();
    const { getConfig } = useConfig();
    const [logTarget, setLogTarget] = useState(() => ({
        namespace: initialNamespace,
        pod: initialPod,
        containers: initialContainers,
        siblingPods: initialSiblingPods,
        podContainerMap: initialPodContainerMap,
        ownerName: initialOwnerName,
        podCreationTime: initialPodCreationTime,
    }));

    useEffect(() => {
        const nextSiblingPods = initialSiblingPods || [];
        const nextPodContainerMap = initialPodContainerMap || {};
        const nextContainers = initialContainers || [];

        setLogTarget({
            namespace: initialNamespace,
            pod: initialPod,
            containers: nextContainers,
            siblingPods: nextSiblingPods,
            podContainerMap: nextPodContainerMap,
            ownerName: initialOwnerName,
            podCreationTime: initialPodCreationTime,
        });

        setSelectedPod((prevPod: any) => {
            if (prevPod === ALL_PODS && nextSiblingPods.length > 1) return prevPod;
            return nextSiblingPods.includes(prevPod) ? prevPod : initialPod;
        });

        setSelectedContainer((prevContainer: any) => {
            const selectedPodForContainers = nextSiblingPods.includes(selectedPod) ? selectedPod : initialPod;
            const availableContainers = selectedPodForContainers === ALL_PODS
                ? (nextPodContainerMap[nextSiblingPods[0]] || nextContainers)
                : (nextPodContainerMap[selectedPodForContainers] || nextContainers);

            if (prevContainer === ALL_CONTAINERS && availableContainers.length > 1) return prevContainer;
            return availableContainers.includes(prevContainer) ? prevContainer : (availableContainers[0] || '');
        });
    }, [initialNamespace, initialPod, initialContainers, initialSiblingPods, initialPodContainerMap, initialOwnerName, initialPodCreationTime]);

    const namespace = logTarget.namespace;
    const pod = logTarget.pod;
    const containers = logTarget.containers;
    const siblingPods = logTarget.siblingPods;
    const podContainerMap = logTarget.podContainerMap;
    const ownerName = logTarget.ownerName;
    const podCreationTime = logTarget.podCreationTime;

    // Helper to safely get config with validation and fallback
    const getSafeConfig = useCallback((path: any, defaultValue: any, validator: any) => {
        try {
            const value = getConfig(path);
            if (value === undefined || value === null) return defaultValue;
            if (validator && !validator(value)) {
                console.error(`Invalid config value for ${path}:`, value, '- using default:', defaultValue);
                return defaultValue;
            }
            return value;
        } catch (e: any) {
            console.error(`Error reading config ${path}:`, e, '- using default:', defaultValue);
            return defaultValue;
        }
    }, [getConfig]);

    // UI state
    // Always default to the specific pod that was requested
    const [selectedPod, setSelectedPod] = useState(initialPod);
    // Default to first container for the selected pod, or to the one a Kubikles link names. A link
    // to the open tab selects its container too.
    const linkedIntent = useLinkIntent(tabContext ? intentKey(tabContext, 'logs', initialNamespace, initialPod) : null, intent => {
        if (!intent.container || !containers.includes(intent.container)) return;
        setSelectedPod(initialPod);
        setSelectedContainer(intent.container);
    });
    const [selectedContainer, setSelectedContainer] = useState(() => {
        const linked = linkedIntent?.container;
        return linked && containers.includes(linked) ? linked : (containers[0] || '');
    });
    useTabLink({
        container: selectedContainer && selectedContainer !== ALL_CONTAINERS ? selectedContainer : undefined,
        pod: selectedPod && selectedPod !== ALL_PODS ? selectedPod : undefined,
    });
    const [showPrevious, setShowPrevious] = useState(previous);
    const { reference, mark } = useEvidence();
    const timeReference = reference?.context === currentContext ? reference : null;
    const [marker, setMarker] = useState<number | undefined>(initialReference);
    const [showTimeModal, setShowTimeModal] = useState(false);
    const [sinceTime, setSinceTime] = useState(() => initialReference ? new Date(initialReference - 30000).toISOString() : '');
    const initialPosition = initialReference ? 'end' : getSafeConfig('logs.position', 'end', (v: any) => ['start', 'end', 'all'].includes(v));
    const [viewMode, setViewMode] = useState(initialPosition === 'all' ? 'start' : initialPosition);
    const [autoFollow, setAutoFollow] = useState(true);
    const [downloading, setDownloading] = useState(false);
    const [downloadingBundle, setDownloadingBundle] = useState(false);

    const showDebugDownload = getConfig('debug.showLogSourceMarkers');

    const virtuosoRef = useRef<any>(null);
    const logsContainerRef = useRef<HTMLDivElement>(null);
    const isAtBottomRef = useRef(true);
    const followPinRef = useRef(createFollowPin());

    // Check if this tab is stale
    const isStale = tabContext && tabContext !== currentContext;

    // Get current containers for the selected pod (or first pod if "All Pods")
    const currentContainers = selectedPod === ALL_PODS
        ? ((podContainerMap as Record<string, any>)[siblingPods[0]] || containers)
        : ((podContainerMap as Record<string, any>)[selectedPod] || containers);

    const resolveFreshLogTarget = useCallback(async ({ pod: requestedPod, container: requestedContainer }: any) => {
        if (!resolveFreshPods) return null;

        const fresh = await resolveFreshPods();
        if (!fresh) return null;

        const freshSiblingPods = fresh.siblingPods || [];
        const freshPodContainerMap = fresh.podContainerMap || {};
        const nextPod = requestedPod === ALL_PODS
            ? ALL_PODS
            : freshSiblingPods.includes(requestedPod)
            ? requestedPod
            : fresh.pod;
        const nextContainers = nextPod === ALL_PODS
            ? (freshPodContainerMap[freshSiblingPods[0]] || fresh.containers || [])
            : (freshPodContainerMap[nextPod] || fresh.containers || []);
        const nextContainer = requestedContainer === ALL_CONTAINERS
            ? ALL_CONTAINERS
            : nextContainers.includes(requestedContainer)
            ? requestedContainer
            : (nextContainers[0] || '');

        setLogTarget({
            namespace: fresh.namespace,
            pod: fresh.pod,
            containers: fresh.containers || [],
            siblingPods: freshSiblingPods,
            podContainerMap: freshPodContainerMap,
            ownerName: fresh.ownerName || '',
            podCreationTime: fresh.podCreationTime || '',
        });
        setSelectedPod(nextPod);
        setSelectedContainer(nextContainer);

        return {
            namespace: fresh.namespace,
            pod: nextPod,
            container: nextContainer,
            containers: nextContainers,
            siblingPods: freshSiblingPods,
            podContainerMap: freshPodContainerMap,
        };
    }, [resolveFreshPods]);

    // Log streaming hook
    const stream = useLogStream({
        namespace,
        pod: selectedPod,
        container: selectedContainer,
        containers: currentContainers, // Pass all containers for "All Containers" mode
        siblingPods, // Pass sibling pods for "All Pods" mode
        podContainerMap, // Pass pod-container map for "All Pods" mode
        showPrevious,
        sinceTime,
        viewMode,
        initialPosition,
        isStale,
        currentContext,
        resolveFreshLogTarget,
        liveLines: getSafeConfig('logs.liveLines', 50000, (v: number) => Number.isInteger(v) && v >= 1000 && v <= 50000),
        isActive
    });

    const sources = useMemo(() => ({
        pod: selectedPod,
        container: selectedContainer,
        allPods: selectedPod === ALL_PODS,
        allContainers: selectedContainer === ALL_CONTAINERS,
        podContainerMap,
    }), [selectedPod, selectedContainer, podContainerMap]);
    const display = useLogDisplay({
        context: tabContext || currentContext || '',
        namespace, workload: layoutWorkload ?? ownerName, sources,
        entries: stream.logs, count: stream.logCount,
        firstId: stream.firstItemIndex, generation: stream.generation,
        defaultWrap: getSafeConfig('logs.lineWrap', true, (v: unknown) => typeof v === 'boolean'),
        defaultTime: marker != null || getSafeConfig('logs.showTimestamps', false, (v: unknown) => typeof v === 'boolean'),
    });
    const { view, inspect, selected, fieldFilter } = display;
    const { wrap: wrapLines, showTime: showTimestamps } = view;
    const search = useLogSearch({
        logs: stream.logs,
        logCount: stream.logCount,
        firstId: stream.firstItemIndex,
        read: view.read, fieldFilter, isActive,
        getConfig, getSafeConfig,
    });
    const selectionScope = useMemo(() => ({}), [
        stream.generation, fieldFilter, search.displayIsDerived, search.searchRegex,
        search.contextLinesBefore, search.contextLinesAfter,
    ]);
    const applySelectionHighlight = useLogSelection(logsContainerRef, view, search, selectionScope);

    // Auto-follow is active when in 'end' mode with no custom time filter
    const isFollowing = viewMode === 'end' && !sinceTime && !showPrevious && autoFollow && !isStale && !stream.isAllLoaded;

    // Keep collecting lines while the inspector holds the current reading position.
    const followTail = isFollowing && !selected;

    // Manage streaming based on follow state
    useEffect(() => {
        // Use isFetching() for synchronous check to avoid React batching race condition
        // where stream.loading might still be false when this effect runs
        if (connectionMode === 'streaming' && isFollowing && namespace && selectedPod && !stream.loading && !stream.isFetching()) {
            stream.startStreaming();
        } else {
            stream.stopStreaming();
        }
        return () => stream.stopStreaming();
    }, [isFollowing, namespace, selectedPod, selectedContainer, stream.loading, connectionMode]);

    useEffect(() => {
        if (connectionMode !== 'polling' || !isFollowing || !namespace || !selectedPod) return;
        let cancelled = false;
        let timer: number | undefined;
        const poll = async () => {
            await stream.pollNewerLogs();
            if (!cancelled) timer = window.setTimeout(poll, 4_500 + Math.random() * 1_000);
        };
        timer = window.setTimeout(poll, 4_500 + Math.random() * 1_000);
        return () => {
            cancelled = true;
            if (timer !== undefined) window.clearTimeout(timer);
        };
    }, [connectionMode, isFollowing, namespace, selectedPod, selectedContainer, stream.pollNewerLogs]);

    // Toolbar refresh and the application refresh shortcut share one signal.
    // Server mode also raises it when the socket reconnects, to re-list what was missed. A log
    // tab that is following needs that too (lines were lost and the stream may be gone), but a
    // paused tab, or one with its whole history loaded, must keep what it shows.
    const reconnectRefresh = useRef(false);
    useEffect(() => EventsOn('ws:reconnected', () => { reconnectRefresh.current = true; }), []);
    const previousRefresh = useRef(lastRefresh);
    useEffect(() => {
        if (previousRefresh.current === lastRefresh) return;
        previousRefresh.current = lastRefresh;
        const fromReconnect = reconnectRefresh.current;
        reconnectRefresh.current = false;
        if (fromReconnect && !isFollowing) return;
        if (!isStale && namespace && selectedPod) stream.fetchLogs({ refreshTarget: true });
    }, [lastRefresh, isStale, namespace, selectedPod, stream.fetchLogs]);

    // Virtuoso callbacks
    const handleAtBottomStateChange = useCallback((atBottom: any) => {
        isAtBottomRef.current = atBottom;
        followPinRef.current.noteAtBottom(atBottom);
        if (!atBottom && !stream.hasMoreAfter && !isFollowing && !stream.isAllLoaded) {
            stream.setHasMoreAfter(true);
        }
    }, [stream.hasMoreAfter, isFollowing, stream.isAllLoaded]);

    const handleStartReached = useCallback(() => {
        if (stream.isAllLoaded || !stream.hasMoreBefore) return;
        stream.loadOlderLogs();
    }, [stream.isAllLoaded, stream.hasMoreBefore, stream.loadOlderLogs]);

    const handleEndReached = useCallback(() => {
        if (stream.isAllLoaded || !stream.hasMoreAfter || isFollowing) return;
        stream.loadNewerLogs();
    }, [stream.isAllLoaded, stream.hasMoreAfter, isFollowing, stream.loadNewerLogs]);

    // Scroll helpers
    const scrollToTop = useCallback(() => {
        isAtBottomRef.current = false;
        followPinRef.current.unpin();
        (virtuosoRef as any).current?.scrollToIndex({ index: 0, behavior: 'auto' });
    }, []);

    const scrollToBottom = useCallback(() => {
        isAtBottomRef.current = true;
        followPinRef.current.pin();
        (virtuosoRef as any).current?.scrollToIndex({ index: 'LAST', behavior: 'auto' });
    }, []);

    // Navigation
    const jumpToStart = () => {
        setMarker(undefined);
        display.close();
        stream.resetChunkState();
        stream.setLogs([]);
        stream.setHasMoreBefore(false);
        stream.setHasMoreAfter(true);
        stream.setIsAllLoaded(false);
        setViewMode('start');
        setSinceTime('');
    };

    const jumpToEnd = () => {
        setMarker(undefined);
        display.close();
        if (showPrevious && !sinceTime && viewMode === 'end') { scrollToBottom(); return; }
        if (viewMode === 'end' && !sinceTime && !showPrevious && !stream.isAllLoaded) {
            const newAutoFollow = !autoFollow;
            setAutoFollow(newAutoFollow);
            if (newAutoFollow) {
                scrollToBottom();
                stream.setHasMoreAfter(false);
            } else {
                stream.setHasMoreAfter(true);
            }
            return;
        }

        stream.resetChunkState();
        stream.setLogs([]);
        stream.setHasMoreBefore(true);
        stream.setHasMoreAfter(false);
        stream.setIsAllLoaded(false);
        setViewMode('end');
        setSinceTime('');
        setAutoFollow(true);
        scrollToBottom();
    };

    const handleTimeApply = (time: any) => {
        display.close();
        setMarker(undefined);
        stream.setIsAllLoaded(false);
        setSinceTime(time);
        setViewMode('end');
        setShowTimeModal(false);
    };

    const handleLoadAll = async () => {
        await stream.loadAllLogs();
        setViewMode('start');
        requestAnimationFrame(() => scrollToTop());
    };

    // Downloads
    const downloadLogs = async () => {
        setDownloading(true);
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const podSuffix = selectedPod === ALL_PODS ? 'all-pods' : selectedPod;
        const containerSuffix = selectedContainer === ALL_CONTAINERS ? 'all-containers' : selectedContainer;
        const filename = `${podSuffix}-${containerSuffix}-${timestamp}.log`;
        try {
            let allLogs;
            const isAllContainers = selectedContainer === ALL_CONTAINERS;

            if (selectedPod === ALL_PODS) {
                // Build pod-container pairs for all pods
                const podPairs = siblingPods.map((podName: any) => ({
                    podName,
                    containerNames: isAllContainers
                        ? ((podContainerMap as Record<string, any>)[podName] || containers)
                        : (selectedContainer ? [selectedContainer] : [])
                }));
                allLogs = await GetAllPodsLogsAll(namespace, podPairs, isAllContainers, showTimestamps, showPrevious);
            } else if (isAllContainers) {
                allLogs = await GetAllContainersLogsAll(namespace, selectedPod, currentContainers, showTimestamps, showPrevious);
            } else {
                allLogs = await GetAllPodLogs(namespace, selectedPod, selectedContainer, showTimestamps, showPrevious);
            }
            await SavePodLogs(allLogs, filename);
        } catch (err: any) {
            console.error('Failed to save logs:', err);
            stream.setFetchError(`Failed to download logs: ${err}`);
        } finally {
            setDownloading(false);
        }
    };

    const downloadBundle = async () => {
        setDownloadingBundle(true);
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const bundleName = ownerName || pod;
        const filename = `${bundleName}-${timestamp}.zip`;

        try {
            const entries = [];
            const podsToDownload = siblingPods.length > 0 ? siblingPods : [pod];

            for (const podName of podsToDownload) {
                const podContainers = (podContainerMap as Record<string, any>)[podName] || containers;
                for (const containerName of podContainers) {
                    try {
                        const logs = await GetAllPodLogs(namespace, podName, containerName, showTimestamps, showPrevious);
                        entries.push({ podName, containerName, logs: logs || '' });
                    } catch (err: any) {
                        entries.push({ podName, containerName, logs: `Error fetching logs: ${err}` });
                    }
                }
            }
            await SaveLogsBundle(entries, filename);
        } catch (err: any) {
            console.error('Failed to save logs bundle:', err);
            stream.setFetchError(`Failed to download logs bundle: ${err}`);
        } finally {
            setDownloadingBundle(false);
        }
    };

    const downloadLoadedLogs = async () => {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `${selectedPod}-${timestamp}.log`;
        try {
            await SavePodLogs(logsToVisibleString(stream.getEntries(), showTimestamps), filename);
        } catch (err: any) {
            console.error('Failed to save loaded logs:', err);
        }
    };

    const downloadDebugLogs = async () => {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `DEBUG-${selectedPod}-${timestamp}.log`;
        try {
            await SavePodLogs(logsToDebugString(stream.getEntries()), filename);
        } catch (err: any) {
            console.error('Failed to save debug logs:', err);
        }
    };

    const inspectTime = useCallback((entry: any, id: number) => {
        followPinRef.current.unpin();
        setAutoFollow(false);
        if (selected?.entry !== entry) inspect(entry, id);
    }, [inspect, selected]);
    const focused = useMemo(() => {
        const entry = selected?.entry;
        if (!entry?.timestamp || !Number.isFinite(Date.parse(entry.timestamp))) return null;
        const { fields } = view.read(entry);
        const name = fields.get('@pod') || selectedPod;
        const observation: Observation = {
            context: tabContext || currentContext, namespace, kind: 'Pod', name,
            container: fields.get('@container') || selectedContainer,
            uid: name === initialPod ? podUID : undefined, at: Date.parse(entry.timestamp),
            source: showPrevious ? 'Previous container logs' : 'Container logs',
            text: entry.timestamp + ' ' + stripAnsiCodes(entry.content),
        };
        return observation;
    }, [selected, view.read, namespace, selectedPod, selectedContainer, initialPod, podUID, showPrevious, tabContext, currentContext]);
    const markerIndex = useMemo(() => {
        if (marker == null || stream.loading) return -1;
        return stream.logs.findIndex((entry: any) => Date.parse(entry.timestamp) >= marker);
    }, [marker, stream.loading, stream.logs, stream.logCount, stream.firstItemIndex]);
    const nearMarker = markerIndex >= 0 ? stream.logs[markerIndex] : null;
    const getDisplayRow = search.getRow;
    const renderLogItem = useCallback((index: number) => {
        const row = getDisplayRow(index);
        if (!row) return null;
        if (row.isSkipIndicator) return <SkipIndicator count={row.skippedCount!} />;
        return (
            <LogRow entry={row.entry} id={row.originalIndex!} view={view} inspect={inspect}
                anchor={nearMarker === row.entry} onTime={inspectTime}
                selected={selected?.entry === row.entry} regex={row.isMatch ? search.searchRegex : null} />
        );
    }, [getDisplayRow, view, inspect, inspectTime, selected, nearMarker, search.searchRegex]);

    const listContext = useMemo<LogListContext>(() => ({
        loadingBefore: stream.loadingBefore,
        hasMoreBefore: stream.hasMoreBefore,
        loadingAfter: stream.loadingAfter,
        trimmedCount: stream.trimmedCount,
    }), [stream.loadingBefore, stream.hasMoreBefore, stream.loadingAfter, stream.trimmedCount]);

    // Filtered rows are a derived list, so ids from the live buffer do not apply to it.
    const filteredView = search.displayIsDerived;
    const listFirstIndex = filteredView ? 10000 : stream.firstItemIndex;
    // Entering or leaving the filtered list remounts the scroller, which stays hidden until it has
    // measured rows. Cover that window with a loading state instead of a blank pane.
    const listKey = filteredView ? 'filtered' : 'live';
    const [readyListKey, setReadyListKey] = useState(listKey);
    const listCovered = isListCovered(listKey, readyListKey, search.displayCount);
    useEffect(() => {
        if (readyListKey === listKey) return;
        return watchListReady(
            () => isListShown(logsContainerRef.current),
            () => setReadyListKey(listKey),
        );
    }, [listKey, readyListKey]);

    // User scrolling releases or restores the follow pin (see followPin.ts).
    useEffect(() => {
        const container = logsContainerRef.current;
        if (!container) return;
        const pin = followPinRef.current;
        // A sideways swipe over unwrapped lines is not vertical scrolling.
        const onWheel = (e: WheelEvent) => { if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) pin.noteWheel(e.deltaY); };
        const onInput = () => pin.noteUserInput();
        // Only keys that scroll count, and only without a command modifier (copy, find, tab switching).
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const direction = followKeyDirection(e.key, e.shiftKey);
            if (direction) pin.noteUserInput(direction);
            // End states the intent outright. The native jump lands on the end as it was when the
            // key was pressed, and on a busy stream that is already more than the slack away from
            // the real end, so the pin would not come back from the scroll event alone.
            if (e.key === 'End') {
                pin.pin();
                (virtuosoRef as any).current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'auto' });
            }
        };
        const onDown = (e: PointerEvent) => {
            if (!(e.target as Element)?.closest('button')) pin.setHeld(true);
        };
        const onUp = () => pin.setHeld(false);
        let lastTop = -1;
        const onScroll = (e: Event) => {
            const el = e.target as HTMLElement | null;
            if (!el || typeof el.scrollHeight !== 'number') return;
            // Horizontal scrolling fires scroll events too; the distance to the end did not change by it.
            if (el.scrollTop === lastTop) return;
            lastTop = el.scrollTop;
            pin.noteScroll(el.scrollHeight - el.scrollTop - el.clientHeight);
        };
        container.addEventListener('wheel', onWheel, { passive: true });
        container.addEventListener('touchmove', onInput, { passive: true });
        container.addEventListener('keydown', onKey);
        container.addEventListener('pointerdown', onDown);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        // A drag that ends outside the window (app switch) never delivers pointerup here.
        window.addEventListener('blur', onUp);
        // Scroll events do not bubble, so listen in the capture phase.
        container.addEventListener('scroll', onScroll, { capture: true, passive: true });
        return () => {
            container.removeEventListener('wheel', onWheel);
            container.removeEventListener('touchmove', onInput);
            container.removeEventListener('keydown', onKey);
            container.removeEventListener('pointerdown', onDown);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            window.removeEventListener('blur', onUp);
            container.removeEventListener('scroll', onScroll, { capture: true });
        };
    }, []);

    // Rows and history headers may finish measuring after the first scroll, especially when
    // returning to a hidden tab. Coalesce new measurements and batches into one pin per frame.
    const pinFrame = useRef<FrameHandle | null>(null);
    const schedulePin = useCallback(() => {
        if (pinFrame.current || !followTail || !isActive || !followPinRef.current.isPinned()) return;
        pinFrame.current = requestFrameOrTimeout(() => {
            pinFrame.current = null;
            if (!followPinRef.current.isPinned()) return;
            // scrollToIndex retries as heights settle, even after the user has unpinned.
            // Use the measured end once. A new measurement schedules its own guarded pin.
            const scroller = logsContainerRef.current?.querySelector<HTMLElement>('[data-virtuoso-scroller]');
            if (scroller && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight) {
                scroller.scrollTop = scroller.scrollHeight;
            }
        });
    }, [followTail, isActive]);
    // Virtuoso's built-in followOutput scrolls on viewport shrink even when its callback
    // returns false. Handle resizing here too, so opening Details never jumps to the tail.
    useEffect(() => {
        const observer = new ResizeObserver(schedulePin);
        const container = logsContainerRef.current;
        if (container) observer.observe(container);
        return () => {
            observer.disconnect();
            pinFrame.current?.cancel();
            pinFrame.current = null;
        };
    }, [schedulePin]);
    const onListHeight = useCallback((height: number) => {
        // WebKit clamps scrollTop if recycling temporarily removes the entire visible
        // range. Keep the last measured extent until Virtuoso publishes the next one.
        logsContainerRef.current?.style.setProperty('--log-height', `${height}px`);
        schedulePin();
    }, [schedulePin]);
    // Trimming can move the tail without changing the count or measured height.
    useEffect(schedulePin, [schedulePin, view, stream.logCount, stream.firstItemIndex, search.displayCount]);

    // Returning to a tab that was hidden: its scroller lost layout, so re-pin to the end when following.
    const wasActiveRef = useRef(isActive);
    useEffect(() => {
        const wasActive = wasActiveRef.current;
        wasActiveRef.current = isActive;
        // Active followers are handled by schedulePin. Leave readers in history alone.
        if (!isActive || wasActive || isFollowing || selected || !isAtBottomRef.current) return;
        const frame = requestAnimationFrame(() => {
            (virtuosoRef as any).current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'auto' });
        });
        return () => cancelAnimationFrame(frame);
    }, [isActive, isFollowing, selected]);

    return (
        <div className="log-viewer flex min-h-0 flex-col h-full bg-background">
            {/* Stale Tab Banner */}
            {isStale && (
                <div className="flex items-center gap-2 px-4 py-2 bg-amber-900/30 border-b border-amber-500/50 text-amber-400 shrink-0">
                    <ExclamationTriangleIcon className="h-5 w-5" />
                    <span className="text-sm">
                        Read-only: These logs are from context <span className="font-medium">{tabContext}</span>. Switch back to view live logs.
                    </span>
                </div>
            )}

            {/* Error/Warning Banner — single slot, fetchError takes precedence */}
            {!isStale && (stream.fetchError || stream.streamDisconnected) && (
                <div className="flex items-center justify-between px-4 py-2 bg-amber-900/30 border-b border-amber-500/50 text-amber-400 shrink-0">
                    <div className="flex items-center gap-2">
                        <ExclamationTriangleIcon className="h-5 w-5" />
                        <span className="text-sm">{stream.fetchError || stream.disconnectReason || 'Stream disconnected'}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        {stream.fetchError && (
                            <button
                                onClick={stream.clearFetchError}
                                className="text-xs text-amber-400 hover:text-amber-300 px-2"
                            >
                                Dismiss
                            </button>
                        )}
                        <button
                            onClick={() => stream.fetchLogs({ refreshTarget: true })}
                            disabled={stream.loading}
                            className="flex items-center gap-1.5 px-3 py-1 text-xs font-medium bg-amber-600 text-white rounded hover:bg-amber-500 transition-colors disabled:opacity-50"
                        >
                            <ArrowPathIcon className={`h-4 w-4 ${stream.loading ? 'animate-spin' : ''}`} />
                            Refresh
                        </button>
                    </div>
                </div>
            )}

            {/* Header Bar */}
            <div className="log-toolbar">
                <div className="log-target">
                    <span>{namespace}</span>
                    <button type="button" className="workspace-control" aria-label={isFollowing ? 'Pause live logs' : 'Resume live logs'}
                        disabled={!!isStale} onClick={() => {
                            if (showPrevious) setShowPrevious(false);
                            jumpToEnd();
                            if (showPrevious) setAutoFollow(true);
                        }}>{showPrevious ? 'Previous · Live ↗' : isFollowing ? 'Live · Pause' : 'Paused · Live ↗'}</button>
                </div>
                <div className="log-targets flex items-center gap-4">
                    <div className="flex items-center gap-2">
                        <span className="text-xs text-gray-500">Pod:</span>
                        <div className="min-w-0 flex-1">
                            <SearchSelect
                                options={siblingPods.length > 1
                                    ? [ALL_PODS, ...siblingPods]
                                    : (siblingPods.length > 0 ? siblingPods : [pod])
                                }
                                value={selectedPod}
                                onChange={setSelectedPod}
                                placeholder="Select Pod..."
                                className="text-xs"
                                getOptionLabel={(opt: any) => opt === ALL_PODS ? 'All Pods' : opt}
                            />
                        </div>
                    </div>
                    {currentContainers.length > 0 && (
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="text-xs text-gray-500">Container:</span>
                            <div className="min-w-0 flex-1">
                                <SearchSelect
                                    options={currentContainers.length > 1
                                        ? [ALL_CONTAINERS, ...currentContainers]
                                        : currentContainers
                                    }
                                    value={selectedContainer}
                                    onChange={setSelectedContainer}
                                    placeholder="Select Container..."
                                    className="text-xs"
                                    getOptionLabel={(opt: any) => opt === ALL_CONTAINERS ? 'All Containers' : opt}
                                />
                            </div>
                        </div>
                    )}
                </div>
                <div className="log-controls flex flex-wrap items-center gap-1">
                    <LogDisplayControls display={display} />
                    {/* Search Toggle */}
                    <Tooltip content={search.showSearch ? 'Close search' : 'Search (⌘F)'}>
                        <button
                            aria-label="Search logs" aria-pressed={search.showSearch}
                            onClick={() => search.showSearch ? search.closeSearch() : search.openSearch()}
                            className={`p-1.5 rounded transition-colors ${search.showSearch ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <MagnifyingGlassIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    <div className="w-px h-4 bg-border mx-1" />

                    {/* Wrap Lines Toggle */}
                    <Tooltip content={wrapLines ? 'Disable line wrap' : 'Enable line wrap'}>
                        <button
                            aria-label="Wrap lines" aria-pressed={wrapLines}
                            onClick={display.toggleWrap}
                            className={`p-1.5 rounded transition-colors ${wrapLines ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <Bars3BottomLeftIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    {/* Timestamps Toggle */}
                    <Tooltip content={showTimestamps ? 'Hide timestamps' : 'Show timestamps'}>
                        <button
                            aria-label="Show timestamps" aria-pressed={showTimestamps}
                            onClick={() => display.toggleColumn('@time')}
                            className={`p-1.5 rounded transition-colors ${showTimestamps ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <ClockIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    {/* Previous Container Logs Toggle */}
                    <Tooltip content={showPrevious ? 'Showing previous container logs' : 'Show previous container logs'}>
                        <button
                            aria-label="Show previous container logs" aria-pressed={showPrevious}
                            onClick={() => setShowPrevious(!showPrevious)}
                            disabled={!!isStale}
                            className={`p-1.5 rounded transition-colors disabled:opacity-50 ${showPrevious ? 'bg-amber-500/20 text-amber-400' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <BackwardIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    <div className="w-px h-4 bg-border mx-1" />

                    {/* Jump to Start */}
                    <Tooltip content="Jump to start">
                        <button
                            aria-label="Jump to start" onClick={jumpToStart}
                            disabled={stream.loading || stream.loadingAll || !!stream.fetchError || stream.streamDisconnected}
                            className={`p-1.5 rounded transition-colors disabled:opacity-50 ${viewMode === 'start' && !stream.isAllLoaded ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <ChevronDoubleUpIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    {/* Jump to End / Follow */}
                    <Tooltip content={isFollowing ? "Following logs (click to pause)" : viewMode === 'end' && !sinceTime && !showPrevious ? "Click to resume following" : "Jump to end & follow"}>
                        <button
                            aria-label="Jump to end or toggle follow" onClick={jumpToEnd}
                            disabled={stream.loading || stream.loadingAll || !!stream.fetchError || stream.streamDisconnected}
                            className={`p-1.5 rounded transition-colors disabled:opacity-50 ${isFollowing ? 'bg-green-500/20 text-green-400' : viewMode === 'end' && !sinceTime && !stream.isAllLoaded ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <ChevronDoubleDownIcon className={`w-4 h-4 ${isFollowing ? 'animate-pulse' : ''}`} />
                        </button>
                    </Tooltip>

                    {/* Jump to Time */}
                    <Tooltip content={sinceTime ? `Filtering from: ${sinceTime}` : 'Jump to time'}>
                        <button
                            aria-label="Jump to time" onClick={() => setShowTimeModal(true)}
                            disabled={stream.loadingAll || !!stream.fetchError || stream.streamDisconnected}
                            className={`p-1.5 rounded transition-colors disabled:opacity-50 ${sinceTime ? 'bg-green-500/20 text-green-400' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <CalendarIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    {/* Load All Logs */}
                    <Tooltip content={stream.isAllLoaded ? "All logs loaded" : "Load all logs"}>
                        <button
                            onClick={handleLoadAll}
                            disabled={stream.loading || stream.loadingAll || stream.isAllLoaded || !!stream.fetchError}
                            className={`p-1.5 rounded transition-colors disabled:opacity-50 ${stream.isAllLoaded ? 'bg-green-500/20 text-green-400' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            {stream.loadingAll ? <Spinner /> : <ArrowsPointingOutIcon className="w-4 h-4" />}
                        </button>
                    </Tooltip>

                    <div className="w-px h-4 bg-border mx-1" />

                    {/* Download container logs */}
                    <Tooltip content={
                        selectedPod === ALL_PODS
                            ? (selectedContainer === ALL_CONTAINERS ? "Download merged logs (all pods, all containers)" : "Download merged logs (all pods)")
                            : (selectedContainer === ALL_CONTAINERS ? "Download merged logs (all containers)" : "Download container logs")
                    }>
                        <button
                            aria-label="Download all logs" onClick={downloadLogs}
                            disabled={stream.logCount === 0 || stream.loading || downloading || !!stream.fetchError}
                            className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {downloading ? <Spinner /> : <ArrowDownTrayIcon className="w-4 h-4" />}
                        </button>
                    </Tooltip>

                    {/* Download all pod logs */}
                    {siblingPods.length > 1 && (
                        <Tooltip content="Download all pod logs (zip)">
                            <button
                                aria-label="Download all pod logs as ZIP" onClick={downloadBundle}
                                disabled={stream.loading || downloadingBundle || !!stream.fetchError}
                                className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {downloadingBundle ? <Spinner /> : <ArchiveBoxArrowDownIcon className="w-4 h-4" />}
                            </button>
                        </Tooltip>
                    )}

                    {/* Download loaded logs */}
                    <Tooltip content="Download loaded logs">
                        <button
                            aria-label="Download loaded logs"
                            onClick={downloadLoadedLogs}
                            disabled={stream.logCount === 0}
                            className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            <EyeIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    {/* Debug download (with source markers) - enable via debug.showLogSourceMarkers config */}
                    {showDebugDownload && (
                        <Tooltip content="Download with source markers (debug)">
                            <button
                                aria-label="Download debug logs" onClick={downloadDebugLogs}
                                disabled={stream.logCount === 0}
                                className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <BugAntIcon className="w-4 h-4" />
                            </button>
                        </Tooltip>
                    )}
                </div>
                <LogClock />
            </div>

            {(timeReference || marker || focused) && <div className="log-evidence">
                {marker && <span>Marker · {utcTime(marker)} · {stream.loading ? 'Loading…' : nearMarker
                    ? 'First loaded line at or after marker' : 'No later line loaded'}</span>}
                {timeReference && !isStale && timeReference.at !== marker && <button className="workspace-control" onClick={() => {
                    handleTimeApply(new Date(timeReference.at - 30000).toISOString());
                    setMarker(timeReference.at);
                }}>Align to {utcTime(timeReference.at)}</button>}
                {focused && <>
                    <span className="log-excerpt" title={focused.text}>{focused.text}</span>
                    <PinObservation value={focused} label={showPrevious ? 'Pin previous line' : 'Pin line'} />
                    {!isStale && <button className="inspection-link" onClick={() => mark(focused)}>Mark time</button>}
                    <button className="inspection-link" onClick={() => display.close()}>Dismiss</button>
                </>}
            </div>}
            {/* Search Bar */}
            {search.showSearch && (
                <div className="log-search flex items-center gap-2 px-4 py-2 border-b border-border bg-surface shrink-0">
                    <div className="relative flex-1 max-w-md">
                        <MagnifyingGlassIcon className="pointer-events-none h-4 w-4 text-gray-400 absolute left-3 top-1/2 transform -translate-y-1/2" />
                        <input
                            autoCapitalize="off"
                            ref={search.searchInputRef}
                            type="text"
                            placeholder={search.isRegex ? (search.searchOnEnter ? "Search (regex, Enter)..." : "Search (regex)...") : (search.searchOnEnter ? "Search (Enter)..." : "Search...")}
                            className={`w-full bg-background border rounded-md pl-9 pr-8 py-1.5 text-sm text-white focus:outline-none transition-colors ${search.regexError ? 'border-red-500' : 'border-border focus:border-primary'}`}
                            value={search.searchInput}
                            onChange={(e: any) => search.setSearchInput(e.target.value)}
                            onKeyDown={search.handleSearchKeyDown}
                            autoComplete="off"
                            autoCorrect="off"
                            spellCheck="false"
                        />
                        {search.searchInput && (
                            <button
                                aria-label="Clear log search" onClick={search.clearSearchInput}
                                className="absolute right-2 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-white"
                            >
                                <XMarkIcon className="h-4 w-4" />
                            </button>
                        )}
                    </div>

                    {/* Match count */}
                    {search.searchTerm && !search.regexError && (
                        <span className="text-xs text-gray-400 min-w-[60px]">
                            {search.matchCount} match{search.matchCount !== 1 ? 'es' : ''}
                        </span>
                    )}
                    {search.regexError && (
                        <Tooltip content={search.regexError}>
                            <span className="text-xs text-red-400 truncate max-w-[150px]">Invalid regex</span>
                        </Tooltip>
                    )}

                    <div className="w-px h-4 bg-border" />

                    {/* Search on Enter Toggle */}
                    <Tooltip content={search.searchOnEnter ? 'Search on Enter (click for as-you-type)' : 'Search as you type (click for Enter mode)'}>
                        <button
                            onClick={() => search.setSearchOnEnter(!search.searchOnEnter)}
                            className={`px-2 py-1 text-xs rounded transition-colors font-mono ${search.searchOnEnter ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            ↵
                        </button>
                    </Tooltip>

                    {/* Regex Toggle */}
                    <Tooltip content={search.isRegex ? 'Using regex' : 'Use regex'}>
                        <button
                            aria-label="Use regex" onClick={() => search.setIsRegex(!search.isRegex)}
                            className={`px-2 py-1 text-xs rounded transition-colors ${search.isRegex ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            .*
                        </button>
                    </Tooltip>

                    {/* Filter Only Toggle */}
                    <Tooltip content={search.filterOnly ? 'Showing only matching lines' : 'Show only matching lines'}>
                        <button
                            aria-label="Only matching lines" aria-pressed={search.filterOnly}
                            onClick={() => search.setFilterOnly(!search.filterOnly)}
                            className={`p-1.5 rounded transition-colors ${search.filterOnly ? 'bg-primary/20 text-primary' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                        >
                            <FunnelIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>

                    {/* Context Lines (only when filter is active) */}
                    {search.filterOnly && (
                        <>
                            <div className="w-px h-4 bg-border" />
                            <div className="flex items-center gap-1 text-xs text-gray-400">
                                <span>±</span>
                                <Tooltip content="Decrease context lines before">
                                    <button
                                        onClick={() => search.setContextLinesBefore(Math.max(0, search.contextLinesBefore - 1))}
                                        className="p-0.5 rounded hover:bg-white/10 disabled:opacity-30"
                                        disabled={search.contextLinesBefore === 0}
                                    >
                                        <MinusIcon className="w-3 h-3" />
                                    </button>
                                </Tooltip>
                                <span className="w-4 text-center">{search.contextLinesBefore}</span>
                                <Tooltip content="Increase context lines before">
                                    <button
                                        onClick={() => search.setContextLinesBefore(search.contextLinesBefore + 1)}
                                        className="p-0.5 rounded hover:bg-white/10"
                                    >
                                        <PlusIcon className="w-3 h-3" />
                                    </button>
                                </Tooltip>
                                <span className="text-gray-600">/</span>
                                <Tooltip content="Decrease context lines after">
                                    <button
                                        onClick={() => search.setContextLinesAfter(Math.max(0, search.contextLinesAfter - 1))}
                                        className="p-0.5 rounded hover:bg-white/10 disabled:opacity-30"
                                        disabled={search.contextLinesAfter === 0}
                                    >
                                        <MinusIcon className="w-3 h-3" />
                                    </button>
                                </Tooltip>
                                <span className="w-4 text-center">{search.contextLinesAfter}</span>
                                <Tooltip content="Increase context lines after">
                                    <button
                                        onClick={() => search.setContextLinesAfter(search.contextLinesAfter + 1)}
                                        className="p-0.5 rounded hover:bg-white/10"
                                    >
                                        <PlusIcon className="w-3 h-3" />
                                    </button>
                                </Tooltip>
                            </div>
                        </>
                    )}

                    <div className="w-px h-4 bg-border" />

                    {/* Close Search */}
                    <Tooltip content="Close search (Esc)">
                        <button
                            aria-label="Close log search" onClick={search.closeSearch}
                            className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                        >
                            <XMarkIcon className="w-4 h-4" />
                        </button>
                    </Tooltip>
                </div>
            )}

            {/* Logs Content */}
            <LogFieldFilter display={display} />
            <div className="flex flex-col flex-1 min-h-0">
                <LogGrid display={display} list={virtuosoRef} pinned={followTail && followPinRef.current.isPinned()}>
                    <div ref={logsContainerRef} className="relative flex-1 overflow-hidden text-gray-300 font-mono text-xs" data-selectable-region data-log-region tabIndex={-1}>
                        {stream.loading || stream.loadingAll ? (
                            <div className="flex flex-col items-center justify-center h-full">
                                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                                {stream.loadingAll && (
                                    <span className="mt-3 text-gray-500 text-sm">Loading all logs...</span>
                                )}
                            </div>
                        ) : stream.logCount === 0 ? (
                            <div className="flex items-center justify-center h-full">
                                {showPrevious ? (
                                    <span className="text-amber-400">No previous container logs available.</span>
                                ) : (
                                    <span className="text-gray-500">No logs available.</span>
                                )}
                            </div>
                        ) : (search.displayCount === 0 || (search.searchRegex && search.matchCount === 0 && !stream.isAllLoaded)) ? (
                            <div className="flex flex-col items-center justify-center h-full text-gray-400">
                                <span className="mb-3">No matches found in loaded logs</span>
                                {!stream.isAllLoaded && <button
                                    onClick={handleLoadAll}
                                    className="px-4 py-2 text-sm bg-primary/20 text-primary rounded hover:bg-primary/30 transition-colors"
                                >
                                    Load all logs and search
                                </button>}
                            </div>
                        ) : (
                            <Virtuoso
                                key={listKey}
                                ref={virtuosoRef}
                                style={LOG_LIST_STYLE}
                                className={view.mode === 'raw' ? 'px-2' : ''}
                                totalCount={search.displayCount}
                                firstItemIndex={listFirstIndex}
                                initialTopMostItemIndex={markerIndex >= 0 && !filteredView ? { index: markerIndex, align: 'center' } : viewMode === 'start' ? 0 : Math.max(0, search.displayCount - 1)}
                                itemContent={(index) => renderLogItem(index - listFirstIndex)}
                                totalListHeightChanged={onListHeight}
                                atBottomStateChange={handleAtBottomStateChange}
                                startReached={handleStartReached}
                                endReached={handleEndReached}
                                overscan={200}
                                increaseViewportBy={LOG_LIST_VIEWPORT}
                                itemsRendered={applySelectionHighlight}
                                context={listContext}
                                components={LOG_LIST_COMPONENTS}
                            />
                        )}
                        {listCovered && !stream.loading && !stream.loadingAll && (
                            <div
                                data-testid="log-list-cover"
                                className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-background"
                            >
                                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                                <span className="mt-3 text-gray-500 text-sm">{search.searchTerm ? 'Searching logs...' : 'Loading logs...'}</span>
                            </div>
                        )}
                    </div>
                </LogGrid>
                <LogInspector display={display} regex={search.searchRegex} />
            </div>

            {/* Time Picker Modal */}
            <TimePickerModal
                show={showTimeModal}
                onClose={() => setShowTimeModal(false)}
                onApply={handleTimeApply}
                sinceTime={sinceTime}
                getFirstTimestamp={stream.getFirstTimestamp}
                podCreationTime={podCreationTime}
            />

        </div>
    );
}
