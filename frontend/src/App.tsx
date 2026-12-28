import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useMemo, useState } from 'react';
import {
    K8sProvider, useK8s,
    UIProvider, useUI,
    ContextTabsProvider, useContextTabs,
    MenuProvider,
    DebugProvider,
    ConfigProvider, useConfig,
    NotificationProvider,
    ThemeProvider
} from '~/context';
import Sidebar from '~/components/layout/Sidebar';
import { EvidenceProvider } from '~/components/layout/Evidence';
import InspectionWorkspace from '~/components/layout/InspectionWorkspace';
import '~/components/layout/workspace.css';
import ContextTabStrip from '~/components/layout/ContextTabStrip';
import { PluginPageOutlet } from '~/plugins/PluginPageOutlet';
import { usePluginPages } from '~/plugins/pages';
import { PluginPanel, PluginProviders } from '~/plugins/PluginHost';
import ToastContainer from '~/components/shared/ToastContainer';
// Feature imports - organized by category
// Pulls in Monaco, so it must not be part of the startup chunk graph.
const ConfigEditor = lazy(() => import('~/components/shared/ConfigEditor'));
const CreateResourceModal = lazy(() => import('~/components/shared/CreateResourceModal'));
const PodList = lazy(() => import('~/features/workloads/pods/PodList'));
const DeploymentList = lazy(() => import('~/features/workloads/deployments/DeploymentList'));
const StatefulSetList = lazy(() => import('~/features/workloads/statefulsets/StatefulSetList'));
const DaemonSetList = lazy(() => import('~/features/workloads/daemonsets/DaemonSetList'));
const ReplicaSetList = lazy(() => import('~/features/workloads/replicasets/ReplicaSetList'));
const JobList = lazy(() => import('~/features/workloads/jobs/JobList'));
const CronJobList = lazy(() => import('~/features/workloads/cronjobs/CronJobList'));
const NodeList = lazy(() => import('~/features/cluster/nodes/NodeList'));
const NamespaceList = lazy(() => import('~/features/cluster/namespaces/NamespaceList'));
const EventList = lazy(() => import('~/features/cluster/events/EventList'));
const MetricsList = lazy(() => import('~/features/cluster/metrics/MetricsList'));
const MetricsOverview = lazy(() => import('~/features/cluster/metrics/MetricsOverview'));
const ValidatingWebhookList = lazy(() => import('~/features/cluster/webhooks/ValidatingWebhookList'));
const MutatingWebhookList = lazy(() => import('~/features/cluster/webhooks/MutatingWebhookList'));
const PriorityClassList = lazy(() => import('~/features/cluster/priorityclasses/PriorityClassList'));
const ServiceList = lazy(() => import('~/features/network/services/ServiceList'));
const IngressList = lazy(() => import('~/features/network/ingresses/IngressList'));
const IngressClassList = lazy(() => import('~/features/network/ingressclasses/IngressClassList'));
const NetworkPolicyList = lazy(() => import('~/features/network/networkpolicies/NetworkPolicyList'));
const EndpointsList = lazy(() => import('~/features/network/endpoints/EndpointsList'));
const EndpointSliceList = lazy(() => import('~/features/network/endpointslices/EndpointSliceList'));
const ConfigMapList = lazy(() => import('~/features/config/configmaps/ConfigMapList'));
const SecretList = lazy(() => import('~/features/config/secrets/SecretList'));
const HPAList = lazy(() => import('~/features/config/hpas/HPAList'));
const PDBList = lazy(() => import('~/features/config/pdbs/PDBList'));
const ResourceQuotaList = lazy(() => import('~/features/config/resourcequotas/ResourceQuotaList'));
const LimitRangeList = lazy(() => import('~/features/config/limitranges/LimitRangeList'));
const LeaseList = lazy(() => import('~/features/config/leases/LeaseList'));
const PVCList = lazy(() => import('~/features/storage/pvc/PVCList'));
const PVList = lazy(() => import('~/features/storage/pv/PVList'));
const StorageClassList = lazy(() => import('~/features/storage/storageclass/StorageClassList'));
const CSIDriverList = lazy(() => import('~/features/storage/csidrivers/CSIDriverList'));
const CSINodeList = lazy(() => import('~/features/storage/csinodes/CSINodeList'));
const ServiceAccountList = lazy(() => import('~/features/access-control/serviceaccounts/ServiceAccountList'));
const RoleList = lazy(() => import('~/features/access-control/roles/RoleList'));
const ClusterRoleList = lazy(() => import('~/features/access-control/clusterroles/ClusterRoleList'));
const RoleBindingList = lazy(() => import('~/features/access-control/rolebindings/RoleBindingList'));
const ClusterRoleBindingList = lazy(() => import('~/features/access-control/clusterrolebindings/ClusterRoleBindingList'));
const CRDList = lazy(() => import('~/features/customresources/definitions/CRDList'));
const CustomResourceList = lazy(() => import('~/features/customresources/instances/CustomResourceList'));
const PortForwardList = lazy(() => import('~/features/portforwards/PortForwardList'));
import { usePerformancePanel } from '~/hooks/usePerformancePanel';
import Logger from '~/utils/Logger';
import { checkOverrides, connectionSetting } from '~/utils/contextPreferences';
import { LogMessage, SetConnectionTestTimeouts, SetEventCoalescerFrameInterval, SetExtraKubeconfigPaths, SetK8sAPITimeout } from 'wailsjs/go/app/App';
import { Environment, EventsOn } from 'wailsjs/runtime/runtime';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import { isMacPlatform } from '~/utils/platform';
import ConfirmModal from '~/components/shared/ConfirmModal';
import CommandPalette from '~/components/shared/CommandPalette';
import ConnectionError from '~/components/shared/ConnectionError';
import LinkController from '~/components/links/LinkController';
import LinkBoundary from '~/components/links/LinkBoundary';
import { MainListContext, type FrozenList } from '~/context/MainListContext';
import { mainLinkAttrs } from '~/lib/links/capture';
import { splitCrView } from '~/lib/links/kinds';

// Zoom constants
const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
const ZOOM_DEFAULT = 1.0;
const ZOOM_STORAGE_KEY = 'kubikles-zoom-level';

function MainLayout() {
    const {
        activeView,
        setActiveView,
        activeTabId,
        closeTab,
    } = useUI();
    const { offline } = usePluginPages();

    const {
        contexts,
        sortedContexts,
        currentContext,
        refreshContextsIfChanged,
        refreshNamespaces,
        triggerRefresh,
        currentNamespace,
        selectedNamespaces,
        connectionError,
        isConnecting,
        retryConnection
    } = useK8s();

    const { selectContext, colorOf } = useContextTabs();
    const currentContextColor = colorOf(currentContext);
    const handleContextChange = useCallback((ctx: string) => selectContext(ctx, false), [selectContext]);
    const handleContextAdd = useCallback((ctx: string) => selectContext(ctx, true), [selectContext]);

    const { getConfig, showConfigEditor } = useConfig();
    const { openPerformancePanel } = usePerformancePanel();
    // Zoom state - persisted to localStorage
    const [zoomLevel, setZoomLevel] = useState(() => {
        const saved = localStorage.getItem(ZOOM_STORAGE_KEY);
        return saved ? parseFloat(saved) : ZOOM_DEFAULT;
    });

    // CSS zoom scales the controls, but leaves media query widths unchanged.
    const docked = `(min-width: ${870 * zoomLevel}px)`;
    const [compact, setCompact] = useState(() => !window.matchMedia(docked).matches);
    const [navigation, setNavigation] = useState(!compact);
    useLayoutEffect(() => {
        const media = window.matchMedia(docked);
        const update = () => {
            if (compact === !media.matches) return; // Keep a manual toggle within the same layout.
            setCompact(!media.matches);
            setNavigation(media.matches);
        };
        update();
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, [docked, compact]);
    useEffect(() => {
        if (!navigation || !compact) return;
        const dismiss = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role="dialog"],[role="listbox"]')) {
                setNavigation(false);
            }
        };
        window.addEventListener('keydown', dismiss);
        return () => window.removeEventListener('keydown', dismiss);
    }, [navigation, compact]);
    const lastSelectableRegion = useRef<HTMLElement | null>(null);
    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const openCommands = useCallback(() => {
        if (compact) setNavigation(false);
        setCommandPaletteOpen(true);
    }, [compact]);
    const [mac, setMac] = useState(() => isMacPlatform());
    const desktop = !isInServerMode();
    useEffect(() => {
        if (desktop) Environment().then((env: { platform: string }) => setMac(env.platform === 'darwin')).catch(() => {});
    }, [desktop]);
    const jumpShortcut = mac ? '⌘ K' : 'Ctrl K';
    const [showGenericCreateModal, setShowGenericCreateModal] = useState(false);

    // Apply zoom level to document body and emit event for settings sync
    useLayoutEffect(() => {
        document.body.style.zoom = zoomLevel.toString();
        document.body.style.setProperty('--workspace-zoom', zoomLevel.toString());
        localStorage.setItem(ZOOM_STORAGE_KEY, zoomLevel.toString());
        // Emit custom event for settings panel to sync
        window.dispatchEvent(new CustomEvent('zoom:changed', { detail: zoomLevel }));
    }, [zoomLevel]);

    // Listen for zoom events from Go menu
    useEffect(() => {
        const handleZoomIn = () => {
            setZoomLevel(prev => Math.min(prev + ZOOM_STEP, ZOOM_MAX));
        };
        const handleZoomOut = () => {
            setZoomLevel(prev => Math.max(prev - ZOOM_STEP, ZOOM_MIN));
        };
        const handleZoomReset = () => {
            setZoomLevel(ZOOM_DEFAULT);
        };

        const applySetting = (event: Event) => {
            const zoom = (event as CustomEvent<number>).detail;
            if (Number.isFinite(zoom) && zoom >= ZOOM_MIN && zoom <= ZOOM_MAX) setZoomLevel(zoom);
        };
        window.addEventListener('zoom:apply', applySetting);
        const cancelZoomIn = EventsOn('zoom:in', handleZoomIn);
        const cancelZoomOut = EventsOn('zoom:out', handleZoomOut);
        const cancelZoomReset = EventsOn('zoom:reset', handleZoomReset);

        return () => {
            window.removeEventListener('zoom:apply', applySetting);
            cancelZoomIn();
            cancelZoomOut();
            cancelZoomReset();
        };
    }, []);

    // Cmd/Ctrl+scroll to zoom (can be disabled in settings)
    const scrollZoomEnabled = getConfig('ui.scrollZoomEnabled') !== false;
    useEffect(() => {
        if (!scrollZoomEnabled) return;

        const handleWheel = (e: WheelEvent) => {
            if (e.metaKey || e.ctrlKey) {
                e.preventDefault();
                const delta = e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
                setZoomLevel(prev => Math.min(Math.max(prev + delta, ZOOM_MIN), ZOOM_MAX));
            }
        };

        window.addEventListener('wheel', handleWheel, { passive: false });
        return () => window.removeEventListener('wheel', handleWheel);
    }, [scrollZoomEnabled]);

    // Apply event coalescer frame interval from config
    const eventCoalescerMs = getConfig('performance.eventCoalescerMs') || 16;
    useEffect(() => {
        SetEventCoalescerFrameInterval(eventCoalescerMs);
    }, [eventCoalescerMs]);

    // Apply Kubernetes API timeout from config
    const apiTimeoutMs = connectionSetting(getConfig, currentContext, 'apiTimeoutMs') || 60000;
    useEffect(() => {
        SetK8sAPITimeout(apiTimeoutMs);
    }, [apiTimeoutMs]);

    const testTimeout = getConfig('kubernetes.connectionTestTimeoutSeconds') || 5;
    const testOverrides = checkOverrides(getConfig('kubernetes.contextOverrides'));
    useEffect(() => {
        SetConnectionTestTimeouts(testTimeout, testOverrides).catch((error: unknown) =>
            Logger.warn('Unable to update connection check timeouts', error, 'k8s'));
    }, [testTimeout, JSON.stringify(testOverrides)]);

    // Apply extra kubeconfig paths from config
    const extraKubeconfigPaths = getConfig('kubernetes.extraKubeconfigPaths') || [];
    const hadExtraPaths = useRef(false);
    useEffect(() => {
        let current = true;
        const changed = hadExtraPaths.current || extraKubeconfigPaths.length > 0;
        hadExtraPaths.current = extraKubeconfigPaths.length > 0;
        SetExtraKubeconfigPaths(extraKubeconfigPaths).then(() => {
            if (current && changed) void refreshContextsIfChanged();
        }).catch((error: unknown) => Logger.warn('Unable to update kubeconfig paths', error, 'k8s'));
        return () => { current = false; };
    }, [JSON.stringify(extraKubeconfigPaths)]);

    // Track last-clicked selectable region for Cmd+A scoping
    useEffect(() => {
        const handleMouseDown = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            const region = target.closest('[data-selectable-region]') as HTMLElement | null;
            if (region) lastSelectableRegion.current = region;
        };
        document.addEventListener('mousedown', handleMouseDown);
        return () => document.removeEventListener('mousedown', handleMouseDown);
    }, []);

    // Global Keyboard Shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.target instanceof Element && e.target.closest('dialog.settings-dialog')) return;
            // Leave terminal and editor key sequences to the focused control.
            const jump = !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k'
                && !(e.target instanceof Element && e.target.closest('.xterm,.monaco-editor,textarea,[contenteditable="true"],[aria-modal="true"]'));
            const commands = e.shiftKey && e.key.toLowerCase() === 'p';
            if ((e.metaKey || e.ctrlKey) && !e.defaultPrevented && !e.isComposing && (jump || commands)) {
                e.preventDefault();
                openCommands();
                return;
            }

            // Cmd+Option+P / Ctrl+Alt+P - Performance Panel
            if ((e.metaKey || e.ctrlKey) && e.altKey && e.key.toLowerCase() === 'p') {
                e.preventDefault();
                openPerformancePanel();
                return;
            }

            // Cmd+A / Ctrl+A - Scope selection to active component
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
                const active = document.activeElement as HTMLElement;
                // Let Monaco, xterm, inputs, and textareas handle their own Cmd+A
                if (active?.closest('.monaco-editor') || active?.closest('.xterm') ||
                    active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA' ||
                    active?.getAttribute('contenteditable') === 'true') {
                    return;
                }
                // Find nearest selectable region from focused element, or fall back to last-clicked
                const region = active?.closest('[data-selectable-region]') as HTMLElement ||
                    lastSelectableRegion.current;
                if (region && document.contains(region)) {
                    e.preventDefault();
                    const sel = window.getSelection();
                    if (sel) {
                        sel.removeAllRanges();
                        sel.selectAllChildren(region);
                    }
                } else {
                    // No selectable region — prevent selecting the entire app
                    e.preventDefault();
                }
                return;
            }

            // Cmd+W / Ctrl+W - Close active bottom tab
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
                e.preventDefault();
                if (activeTabId) {
                    closeTab(activeTabId);
                }
                return;
            }

            // Cmd+R / Ctrl+R - Refresh
            if ((e.metaKey || e.ctrlKey) && e.key === 'r') {
                e.preventDefault();
                if (connectionError || isConnecting) return;
                const msg = "Refresh triggered via shortcut";
                console.log(msg);
                LogMessage(msg).catch((err: any) => console.error("Failed to log debug:", err));

                // Use the lightweight context refresh: fetchContexts() sets
                // isConnecting(true) and only clears it when currentContext changes,
                // so on a same-context refresh the UI gets stuck on the connecting
                // screen. refreshContextsIfChanged() updates the list without that.
                refreshContextsIfChanged();
                refreshNamespaces();
                triggerRefresh(); // Signal all data hooks to re-fetch
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [refreshContextsIfChanged, refreshNamespaces, triggerRefresh, openPerformancePanel, activeTabId, closeTab, connectionError, isConnecting, openCommands]);

    // The main list takes Kubikles link requests for this view and context.
    const frozen = useRef(new Map<string, FrozenList>());
    const key = JSON.stringify([currentContext, activeView, selectedNamespaces]);
    const mainListInfo = useMemo(() => ({
        view: activeView, context: currentContext,
        remember(snapshot: FrozenList) {
            const cache = frozen.current;
            cache.delete(key);
            cache.set(key, snapshot);
            if (cache.size > 8) cache.delete(cache.keys().next().value!);
        },
    }), [activeView, currentContext, key]);

    // Custom resource view id: cr:{group}:{version}:{plural}:{kind}:{namespaced} (lib/links/kinds.ts).
    const parsedCRView = useMemo(() => {
        const cr = splitCrView(activeView);
        if (!cr) return null;
        return { group: cr.group, version: cr.version, resource: cr.plural, kind: cr.kind, namespaced: cr.namespaced };
    }, [activeView]);

    const renderContent = () => {
        // Handle custom resource views
        if (parsedCRView) {
            return (
                <CustomResourceList
                    key={activeView} // Force remount when view changes
                    crdInfo={parsedCRView}
                    isVisible={true}
                />
            );
        }

        switch (activeView) {
            case 'pods': return <PodList isVisible={true} />;
            case 'deployments': return <DeploymentList isVisible={true} />;
            case 'statefulsets': return <StatefulSetList isVisible={true} />;
            case 'daemonsets': return <DaemonSetList isVisible={true} />;
            case 'replicasets': return <ReplicaSetList isVisible={true} />;
            case 'jobs': return <JobList isVisible={true} />;
            case 'cronjobs': return <CronJobList isVisible={true} />;
            case 'nodes': return <NodeList isVisible={true} />;
            case 'namespaces': return <NamespaceList isVisible={true} />;
            case 'events': return <EventList isVisible={true} />;
            case 'metrics': return <MetricsOverview isVisible={true} />; // backward compat
            case 'metrics-overview': return <MetricsOverview isVisible={true} />;
            case 'metrics-settings': return <MetricsList isVisible={true} />;
            case 'services': return <ServiceList isVisible={true} />;
            case 'ingresses': return <IngressList isVisible={true} />;
            case 'ingressclasses': return <IngressClassList isVisible={true} />;
            case 'configmaps': return <ConfigMapList isVisible={true} />;
            case 'secrets': return <SecretList isVisible={true} />;
            case 'pvcs': return <PVCList isVisible={true} />;
            case 'pvs': return <PVList isVisible={true} />;
            case 'storageclasses': return <StorageClassList isVisible={true} />;
            case 'crds': return <CRDList isVisible={true} />;
            case 'portforwards': return <PortForwardList isVisible={true} />;
            case 'serviceaccounts': return <ServiceAccountList isVisible={true} />;
            case 'roles': return <RoleList isVisible={true} />;
            case 'clusterroles': return <ClusterRoleList isVisible={true} />;
            case 'rolebindings': return <RoleBindingList isVisible={true} />;
            case 'clusterrolebindings': return <ClusterRoleBindingList isVisible={true} />;
            case 'networkpolicies': return <NetworkPolicyList isVisible={true} />;
            case 'endpoints': return <EndpointsList isVisible={true} />;
            case 'endpointslices': return <EndpointSliceList isVisible={true} />;
            case 'hpas': return <HPAList isVisible={true} />;
            case 'pdbs': return <PDBList isVisible={true} />;
            case 'resourcequotas': return <ResourceQuotaList isVisible={true} />;
            case 'limitranges': return <LimitRangeList isVisible={true} />;
            case 'validatingwebhooks': return <ValidatingWebhookList isVisible={true} />;
            case 'mutatingwebhooks': return <MutatingWebhookList isVisible={true} />;
            case 'priorityclasses': return <PriorityClassList isVisible={true} />;
            case 'leases': return <LeaseList isVisible={true} />;
            case 'csidrivers': return <CSIDriverList isVisible={true} />;
            case 'csinodes': return <CSINodeList isVisible={true} />;
            default: return <div className="p-4">Unknown View: {activeView}</div>;
        }
    };

    return (
        <>
            <div className="kubikles-workspace flex h-full bg-background text-text font-sans" data-navigation={navigation ? 'open' : 'closed'}
                data-native-mac={desktop && mac || undefined} data-drawer={compact || undefined}>
                {compact && navigation && <button type="button" className="workspace-shade" aria-label="Close navigation" onClick={() => setNavigation(false)} />}
                <Sidebar
                    activeView={activeView}
                    onViewChange={view => {
                        setActiveView(view);
                        if (compact) setNavigation(false);
                    }}
                    contexts={sortedContexts}
                    currentContext={currentContext}
                    onContextChange={handleContextChange}
                    onContextAdd={handleContextAdd}
                    onContextSelectorOpen={refreshContextsIfChanged}
                    contextColor={currentContextColor}
                    onNavigation={() => setNavigation(false)}
                    onCommands={openCommands}
                    jumpShortcut={jumpShortcut}
                />
                <main className="flex-1 flex flex-col overflow-hidden">
                    <ContextTabStrip navigation={navigation} onNavigation={() => setNavigation(true)}
                        onCommands={openCommands} jumpShortcut={jumpShortcut} />
                    {!offline.has(activeView) && isConnecting && !connectionError ? (
                        <div className="flex-1 flex items-center justify-center">
                            <div className="text-center">
                                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                                <p className="text-gray-400">
                                    Connecting to {currentContext || 'cluster'}...
                                </p>
                            </div>
                        </div>
                    ) : !offline.has(activeView) && connectionError ? (
                        <ConnectionError
                            error={connectionError}
                            snapshot={frozen.current.get(key)}
                            onRetry={retryConnection}
                            isRetrying={isConnecting}
                        />
                    ) : (
                        <InspectionWorkspace>
                            <div className="h-full min-w-0 overflow-hidden" {...mainLinkAttrs} data-selectable-region tabIndex={-1}>
                                <MainListContext.Provider value={mainListInfo}>
                                    <PluginPageOutlet view={activeView} renderCore={renderContent} />
                                </MainListContext.Provider>
                            </div>
                        </InspectionWorkspace>
                    )}
                </main>
                <PluginPanel />
            </div>
            <LinkBoundary>
                <LinkController />
            </LinkBoundary>
            <ConfirmModal />
            {showConfigEditor && (
                <Suspense fallback={null}>
                    <ConfigEditor />
                </Suspense>
            )}
            <CommandPalette
                isOpen={commandPaletteOpen}
                onClose={() => setCommandPaletteOpen(false)}
                onCreateResource={() => setShowGenericCreateModal(true)}
            />
            {showGenericCreateModal && !connectionError && !isConnecting && (
                <Suspense fallback={null}>
                    <CreateResourceModal
                        isOpen={showGenericCreateModal}
                        onClose={() => setShowGenericCreateModal(false)}
                        onSuccess={triggerRefresh}
                        view={activeView}
                        namespace={currentNamespace}
                    />
                </Suspense>
            )}
        </>
    );
}

function Workspace() {
    const { config } = useConfig();
    const [chooseOnLaunch] = useState(() => config.app?.startup === 'pick');
    return <K8sProvider chooseOnLaunch={chooseOnLaunch}>
        <UIProvider restorePins={config.app?.restorePins === true}>
            <ContextTabsProvider restore={config.app?.startup === 'tabs'}>
                <PluginProviders>
                    <MenuProvider>
                        <EvidenceProvider><MainLayout /></EvidenceProvider>
                        <ToastContainer />
                    </MenuProvider>
                </PluginProviders>
            </ContextTabsProvider>
        </UIProvider>
    </K8sProvider>;
}

function App() {
    return (
        <ThemeProvider>
            <DebugProvider>
                <ConfigProvider>
                    <NotificationProvider><Workspace /></NotificationProvider>
                </ConfigProvider>
            </DebugProvider>
        </ThemeProvider>
    );
}

export default App;
