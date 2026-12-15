import React, { lazy, Suspense, useCallback, useEffect, useRef, useMemo, useState } from 'react';
import {
    K8sProvider, useK8s,
    UIProvider, useUI,
    ContextTabsProvider, useContextTabs,
    MenuProvider,
    DebugProvider,
    ConfigProvider, useConfig,
    NotificationProvider,
    ThemeProvider,
    AIChatProvider, useAIChat,
    IssueDetectorProvider
} from '~/context';
import Sidebar from '~/components/layout/Sidebar';
import BottomPanel from '~/components/layout/BottomPanel';
import ContextTabStrip from '~/components/layout/ContextTabStrip';
import AIPanel from '~/components/layout/AIPanel';
import ToastContainer from '~/components/shared/ToastContainer';
// Feature imports - organized by category
// Pulls in Monaco, so it must not be part of the startup chunk graph.
const ConfigEditorDialog = lazy(() => import('~/components/shared/ConfigEditorDialog'));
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
const EmbeddedBrowser = lazy(() => import('~/features/cluster/embeddedbrowser/EmbeddedBrowser'));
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
const HelmReleaseList = lazy(() => import('~/features/helm/releases/HelmReleaseList'));
const HelmRepoList = lazy(() => import('~/features/helm/repos/HelmRepoList'));
const PortForwardList = lazy(() => import('~/features/portforwards/PortForwardList'));
const FlowTimeline = lazy(() => import('~/features/diagnostics/FlowTimeline'));
const MultiLogViewer = lazy(() => import('~/features/diagnostics/MultiLogViewer'));
const ResourceDiff = lazy(() => import('~/features/diagnostics/ResourceDiff'));
const RBACChecker = lazy(() => import('~/features/diagnostics/RBACChecker'));
const IssueDetector = lazy(() => import('~/features/diagnostics/IssueDetector'));
const ScratchPad = lazy(() => import('~/features/diagnostics/ScratchPad'));
import { usePerformancePanel } from '~/hooks/usePerformancePanel';
import { LogMessage, SetEventCoalescerFrameInterval, SetExtraKubeconfigPaths, SetK8sAPITimeout } from 'wailsjs/go/app/App';
import { EventsOn } from 'wailsjs/runtime/runtime';
import ConfirmModal from '~/components/shared/ConfirmModal';
import CommandPalette from '~/components/shared/CommandPalette';
import ConnectionError from '~/components/shared/ConnectionError';
import LinkController from '~/components/links/LinkController';
import LinkBoundary from '~/components/links/LinkBoundary';
import { MainListContext } from '~/context/MainListContext';
import { mainLinkAttrs } from '~/lib/links/capture';
import { splitCrView } from '~/lib/links/kinds';

// Resource templates by view
const resourceTemplates: Record<string, (ns?: string) => string> = {
    pods: (ns) => `apiVersion: v1
kind: Pod
metadata:
  name: my-pod
  namespace: ${ns || 'default'}
spec:
  containers:
    - name: main
      image: nginx:latest
      ports:
        - containerPort: 80
`,
    configmaps: (ns) => `apiVersion: v1
kind: ConfigMap
metadata:
  name: my-configmap
  namespace: ${ns || 'default'}
data:
  key1: value1
  key2: value2
`,
    secrets: (ns) => `apiVersion: v1
kind: Secret
metadata:
  name: my-secret
  namespace: ${ns || 'default'}
type: Opaque
stringData:
  username: admin
  password: changeme
`,
    deployments: (ns) => `apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-deployment
  namespace: ${ns || 'default'}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: my-app
  template:
    metadata:
      labels:
        app: my-app
    spec:
      containers:
        - name: main
          image: nginx:latest
          ports:
            - containerPort: 80
`,
    services: (ns) => `apiVersion: v1
kind: Service
metadata:
  name: my-service
  namespace: ${ns || 'default'}
spec:
  selector:
    app: my-app
  ports:
    - port: 80
      targetPort: 80
  type: ClusterIP
`,
    namespaces: () => `apiVersion: v1
kind: Namespace
metadata:
  name: my-namespace
`,
    jobs: (ns) => `apiVersion: batch/v1
kind: Job
metadata:
  name: my-job
  namespace: ${ns || 'default'}
spec:
  template:
    spec:
      containers:
        - name: job
          image: busybox
          command: ["echo", "Hello"]
      restartPolicy: Never
`,
    cronjobs: (ns) => `apiVersion: batch/v1
kind: CronJob
metadata:
  name: my-cronjob
  namespace: ${ns || 'default'}
spec:
  schedule: "*/5 * * * *"
  jobTemplate:
    spec:
      template:
        spec:
          containers:
            - name: job
              image: busybox
              command: ["echo", "Hello"]
          restartPolicy: Never
`,
    statefulsets: (ns) => `apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: my-statefulset
  namespace: ${ns || 'default'}
spec:
  serviceName: my-statefulset
  replicas: 1
  selector:
    matchLabels:
      app: my-app
  template:
    metadata:
      labels:
        app: my-app
    spec:
      containers:
        - name: main
          image: nginx:latest
          ports:
            - containerPort: 80
`,
    daemonsets: (ns) => `apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: my-daemonset
  namespace: ${ns || 'default'}
spec:
  selector:
    matchLabels:
      app: my-app
  template:
    metadata:
      labels:
        app: my-app
    spec:
      containers:
        - name: main
          image: nginx:latest
`,
    ingresses: (ns) => `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-ingress
  namespace: ${ns || 'default'}
spec:
  rules:
    - host: example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: my-service
                port:
                  number: 80
`,
    pvcs: (ns) => `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: my-pvc
  namespace: ${ns || 'default'}
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
`,
    serviceaccounts: (ns) => `apiVersion: v1
kind: ServiceAccount
metadata:
  name: my-serviceaccount
  namespace: ${ns || 'default'}
`,
    roles: (ns) => `apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: my-role
  namespace: ${ns || 'default'}
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list", "watch"]
`,
    rolebindings: (ns) => `apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: my-rolebinding
  namespace: ${ns || 'default'}
subjects:
  - kind: ServiceAccount
    name: my-serviceaccount
    namespace: ${ns || 'default'}
roleRef:
  kind: Role
  name: my-role
  apiGroup: rbac.authorization.k8s.io
`,
    clusterroles: () => `apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: my-clusterrole
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list", "watch"]
`,
    clusterrolebindings: () => `apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: my-clusterrolebinding
subjects:
  - kind: ServiceAccount
    name: my-serviceaccount
    namespace: default
roleRef:
  kind: ClusterRole
  name: my-clusterrole
  apiGroup: rbac.authorization.k8s.io
`,
    networkpolicies: (ns) => `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: my-networkpolicy
  namespace: ${ns || 'default'}
spec:
  podSelector:
    matchLabels:
      app: my-app
  policyTypes:
    - Ingress
  ingress:
    - from:
        - podSelector:
            matchLabels:
              app: allowed-app
      ports:
        - protocol: TCP
          port: 80
`,
    hpas: (ns) => `apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: my-hpa
  namespace: ${ns || 'default'}
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: my-deployment
  minReplicas: 1
  maxReplicas: 10
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 50
`,
    pdbs: (ns) => `apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: my-pdb
  namespace: ${ns || 'default'}
spec:
  minAvailable: 1
  selector:
    matchLabels:
      app: my-app
`,
    resourcequotas: (ns) => `apiVersion: v1
kind: ResourceQuota
metadata:
  name: my-quota
  namespace: ${ns || 'default'}
spec:
  hard:
    pods: "10"
    requests.cpu: "4"
    requests.memory: 8Gi
    limits.cpu: "8"
    limits.memory: 16Gi
`,
    limitranges: (ns) => `apiVersion: v1
kind: LimitRange
metadata:
  name: my-limitrange
  namespace: ${ns || 'default'}
spec:
  limits:
    - default:
        cpu: 500m
        memory: 512Mi
      defaultRequest:
        cpu: 100m
        memory: 128Mi
      type: Container
`,
};

// Get template for current view
const getResourceTemplate = (viewId: string, namespace: string) => {
    const templateFn = resourceTemplates[viewId];
    if (templateFn) {
        return templateFn(namespace);
    }
    // No template available - return empty
    return '';
};

// Get modal title for current view
const getCreateModalTitle = (viewId: string) => {
    const titles: Record<string, string> = {
        pods: 'Create Pod',
        configmaps: 'Create ConfigMap',
        secrets: 'Create Secret',
        deployments: 'Create Deployment',
        services: 'Create Service',
        namespaces: 'Create Namespace',
        jobs: 'Create Job',
        cronjobs: 'Create CronJob',
        statefulsets: 'Create StatefulSet',
        daemonsets: 'Create DaemonSet',
        ingresses: 'Create Ingress',
        pvcs: 'Create PersistentVolumeClaim',
        serviceaccounts: 'Create ServiceAccount',
        roles: 'Create Role',
        rolebindings: 'Create RoleBinding',
        clusterroles: 'Create ClusterRole',
        clusterrolebindings: 'Create ClusterRoleBinding',
        networkpolicies: 'Create NetworkPolicy',
        hpas: 'Create HorizontalPodAutoscaler',
        pdbs: 'Create PodDisruptionBudget',
        resourcequotas: 'Create ResourceQuota',
        limitranges: 'Create LimitRange',
    };
    return titles[viewId] || 'Create Resource';
};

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
        bottomTabs,
        activeTabId,
        setActiveTabId,
        closeTab,
        closeOtherTabs,
        closeTabsToRight,
        closeAllTabs,
        reorderTabs,
        togglePinTab,
        isTabStale,
        panelHeight,
        setPanelHeight,
        diagnosticParams,
        consumeDiagnosticParams
    } = useUI();

    const {
        contexts,
        sortedContexts,
        currentContext,
        refreshContextsIfChanged,
        refreshNamespaces,
        triggerRefresh,
        currentNamespace,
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
    const { isOpen: aiIsOpen, togglePanel: toggleAI } = useAIChat();
    const isDragging = useRef(false);
    const lastSelectableRegion = useRef<HTMLElement | null>(null);
    const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
    const [showGenericCreateModal, setShowGenericCreateModal] = useState(false);

    // Zoom state - persisted to localStorage
    const [zoomLevel, setZoomLevel] = useState(() => {
        const saved = localStorage.getItem(ZOOM_STORAGE_KEY);
        return saved ? parseFloat(saved) : ZOOM_DEFAULT;
    });

    // Apply zoom level to document body and emit event for settings sync
    useEffect(() => {
        document.body.style.zoom = zoomLevel.toString();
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

        const cancelZoomIn = EventsOn('zoom:in', handleZoomIn);
        const cancelZoomOut = EventsOn('zoom:out', handleZoomOut);
        const cancelZoomReset = EventsOn('zoom:reset', handleZoomReset);

        return () => {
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
    const apiTimeoutMs = getConfig('kubernetes.apiTimeoutMs') || 60000;
    useEffect(() => {
        SetK8sAPITimeout(apiTimeoutMs);
    }, [apiTimeoutMs]);

    // Apply extra kubeconfig paths from config
    const extraKubeconfigPaths = getConfig('kubernetes.extraKubeconfigPaths') || [];
    useEffect(() => {
        SetExtraKubeconfigPaths(extraKubeconfigPaths);
    }, [JSON.stringify(extraKubeconfigPaths)]);

    // Resizing Logic
    const handleMouseDown = (e: React.MouseEvent) => {
        e.preventDefault();
        isDragging.current = true;
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'row-resize';
        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);
    };

    const handleMouseMove = (e: MouseEvent) => {
        if (!isDragging.current) return;
        const windowHeight = window.innerHeight;
        const newHeight = ((windowHeight - e.clientY) / windowHeight) * 100;
        // Limit height between 20% and 80%
        if (newHeight > 20 && newHeight < 80) {
            setPanelHeight(newHeight);
        }
    };

    const handleMouseUp = () => {
        isDragging.current = false;
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
    };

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
            // Cmd+Shift+P / Ctrl+Shift+P - Command Palette
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
                e.preventDefault();
                setCommandPaletteOpen(true);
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
    }, [refreshContextsIfChanged, refreshNamespaces, triggerRefresh, openPerformancePanel, activeTabId, closeTab]);

    // The main list takes Kubikles link requests for this view and context.
    const mainListInfo = useMemo(() => ({ view: activeView, context: currentContext }), [activeView, currentContext]);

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
            case 'flow-timeline': return <FlowTimeline {...(diagnosticParams || {})} onClose={undefined} />;
            case 'multi-log-viewer': return <MultiLogViewer {...(diagnosticParams || {})} onClose={undefined} />;
            case 'resource-diff': return <ResourceDiff {...(diagnosticParams || {})} onClose={undefined} />;
            case 'rbac-checker': return <RBACChecker {...(diagnosticParams || {})} onClose={undefined} />;
            case 'issue-detector': return <IssueDetector onClose={undefined} />;
            case 'scratchpad': return <ScratchPad onClose={undefined} />;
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
            case 'helmreleases': return <HelmReleaseList isVisible={true} />;
            case 'helmrepos': return <HelmRepoList isVisible={true} />;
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
            case 'embedded-browser': return <EmbeddedBrowser />;
            case 'leases': return <LeaseList isVisible={true} />;
            case 'csidrivers': return <CSIDriverList isVisible={true} />;
            case 'csinodes': return <CSINodeList isVisible={true} />;
            default: return <div className="p-4">Unknown View: {activeView}</div>;
        }
    };

    return (
        <>
            <div className="flex h-screen bg-background text-text font-sans">
                <Sidebar
                    activeView={activeView}
                    onViewChange={setActiveView}
                    contexts={sortedContexts}
                    currentContext={currentContext}
                    onContextChange={handleContextChange}
                    onContextAdd={handleContextAdd}
                    onContextSelectorOpen={refreshContextsIfChanged}
                    contextColor={currentContextColor}
                />
                <main className="flex-1 flex flex-col overflow-hidden">
                    <ContextTabStrip />
                    {isConnecting && !connectionError ? (
                        <div className="flex-1 flex items-center justify-center">
                            <div className="text-center">
                                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                                <p className="text-gray-400">
                                    Connecting to {currentContext || 'cluster'}...
                                </p>
                            </div>
                        </div>
                    ) : connectionError ? (
                        <ConnectionError
                            error={connectionError}
                            onRetry={retryConnection}
                            isRetrying={isConnecting}
                        />
                    ) : (
                        /* Split View Container */
                        <div className="flex-1 flex flex-col overflow-hidden">
                            {/* Top Pane: Resource List */}
                            <div
                                className="flex-1 overflow-hidden"
                                style={{
                                    height: bottomTabs.length > 0 ? `${100 - panelHeight}%` : '100%',
                                    ...(currentContextColor ? { boxShadow: `inset 0 0 0 2px ${currentContextColor}`, padding: 2 } : null),
                                }}
                                data-context-color={currentContextColor ?? undefined}
                                {...mainLinkAttrs}
                                data-selectable-region
                                tabIndex={-1}
                            >
                                <MainListContext.Provider value={mainListInfo}>
                                    <Suspense key={activeView} fallback={
                                        <div role="status" aria-live="polite" className="flex h-full items-center justify-center text-gray-400">
                                            Loading view…
                                        </div>
                                    }>
                                        {renderContent()}
                                    </Suspense>
                                </MainListContext.Provider>
                            </div>

                            {/* Bottom Pane */}
                            {bottomTabs.length > 0 && (
                                <>
                                    {/* Drag Handle */}
                                    <div
                                        className="h-1 bg-border hover:bg-primary cursor-row-resize transition-colors"
                                        onMouseDown={handleMouseDown}
                                    />
                                    <BottomPanel
                                        tabs={bottomTabs}
                                        activeTabId={activeTabId}
                                        onTabChange={setActiveTabId}
                                        onTabClose={closeTab}
                                        onCloseOthers={closeOtherTabs}
                                        onCloseToRight={closeTabsToRight}
                                        onCloseAll={closeAllTabs}
                                        onReorder={reorderTabs}
                                        onTogglePin={togglePinTab}
                                        isTabStale={isTabStale}
                                        contextColorOf={colorOf}
                                        height={`${panelHeight}%`}
                                    />
                                </>
                            )}
                        </div>
                    )}
                </main>
                {aiIsOpen && <AIPanel />}
            </div>
            <LinkBoundary>
                <LinkController />
            </LinkBoundary>
            <ConfirmModal />
            {showConfigEditor && (
                <Suspense fallback={null}>
                    <ConfigEditorDialog />
                </Suspense>
            )}
            <CommandPalette
                isOpen={commandPaletteOpen}
                onClose={() => setCommandPaletteOpen(false)}
                onCreateResource={() => setShowGenericCreateModal(true)}
                onToggleAI={toggleAI}
            />
            {showGenericCreateModal && (
                <Suspense fallback={null}>
                    <CreateResourceModal
                        isOpen={showGenericCreateModal}
                        onClose={() => setShowGenericCreateModal(false)}
                        onSuccess={triggerRefresh}
                        title={getCreateModalTitle(activeView)}
                        template={getResourceTemplate(activeView, currentNamespace)}
                    />
                </Suspense>
            )}
        </>
    );
}

function App() {
    return (
        <ThemeProvider>
            <DebugProvider>
                <ConfigProvider>
                    <NotificationProvider>
                        <K8sProvider>
                            <UIProvider>
                                <ContextTabsProvider>
                                <AIChatProvider>
                                    <IssueDetectorProvider>
                                    <MenuProvider>
                                        <MainLayout />
                                        <ToastContainer />
                                    </MenuProvider>
                                    </IssueDetectorProvider>
                                </AIChatProvider>
                                </ContextTabsProvider>
                            </UIProvider>
                        </K8sProvider>
                    </NotificationProvider>
                </ConfigProvider>
            </DebugProvider>
        </ThemeProvider>
    );
}

export default App;
