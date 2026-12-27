import React from 'react';
import { useUI } from '~/context';
import { useK8s } from '~/context';
import { useNotification } from '~/context';
import { DeletePod, EvictPod, EvictPodWithUID, ForceDeletePod, ForceDeletePodWithUID, DeleteObjectWithUID, GetPodEvictionInfo } from 'wailsjs/go/app/App';
import { isReplacedError, selectedUid } from '~/utils/checkedDelete';
import LogViewer from '~/components/shared/log-viewer';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '~/components/lazy';
import { PluginBoundary } from '~/plugins/PluginBoundary';
import { usePlugins } from '~/plugins/PluginHost';
import { fileStorage } from '~/lib/podFiles';
import PodShellTab from './PodShellTab';
import PodDetails from '~/components/shared/PodDetails';
import Logger from '~/utils/Logger';
import { CubeIcon } from '@heroicons/react/24/outline';
import { K8sPod, K8sContainerStatus } from '~/types/k8s';
import { intentKey, takePendingIntent, useLinkOpener } from '~/lib/links/openers';
import { viewForKind } from '~/lib/links/kinds';
import { ALL_PODS } from '~/constants/logs';

interface ContainerWithStatus {
    name: string;
    status: K8sContainerStatus | null;
    isInit: boolean;
}

export interface PodActionsReturn {
    openLogs: (
        namespace: string,
        podName: string,
        containers?: ContainerWithStatus[],
        siblingPods?: string[],
        podContainerMap?: Record<string, string[]>,
        ownerName?: string,
        podCreationTime?: string,
        podUID?: string
    ) => void;
    handleShell: (pod: K8sPod) => void;
    handleFiles: (pod: K8sPod) => void;
    handleEditYaml: (pod: K8sPod) => void;
    handleShowDependencies: (pod: K8sPod) => void;
    handleShowDetails: (pod: K8sPod) => void;
    /** uid (optional): the uid of the selected pod; the call is rejected when the pod was replaced since. */
    handleDelete: (namespace: string, name: string, isTerminating?: boolean, uid?: string) => void;
    handleEvict: (pod: K8sPod) => void;
}

export const usePodActions = (): any => {
    const PodFiles = usePlugins().active.find(plugin => plugin.id === 'pod-files')?.PodFiles;
    const { openTab, closeTab, openModal, closeModal } = useUI();
    const { currentContext } = useK8s();
    const { addNotification } = useNotification();

    const openLogs = (
        namespace: string,
        podName: string,
        containers: ContainerWithStatus[] = [],
        siblingPods: string[] = [],
        podContainerMap: Record<string, string[]> = {},
        ownerName: string = '',
        podCreationTime: string = '',
        podUID?: string
    ): void => {
        Logger.info("Opening logs", { namespace, pod: podName }, 'k8s');
        const isAllPods = podName === ALL_PODS;
        const tabId = isAllPods
            ? `logs-all-${currentContext}-${namespace}/${ownerName || namespace}`
            : `logs-pod-${currentContext}-${namespace}/${podName}`;
        openTab({
            id: tabId,
            title: isAllPods ? (ownerName || 'All Pods') : podName,
            icon: CubeIcon,
            actionLabel: 'Logs',
            keepAlive: true,
            content: <LogViewer namespace={namespace} pod={podName} containers={containers} siblingPods={siblingPods} podContainerMap={podContainerMap} ownerName={ownerName} podCreationTime={podCreationTime} podUID={podUID} tabContext={currentContext} />,
            resourceMeta: { kind: 'Pod', name: podName, namespace, uid: podUID },
        });
    };

    // Helper to build container objects with status
    const getContainersWithStatus = (pod: K8sPod): ContainerWithStatus[] => {
        const initStatuses = pod.status?.initContainerStatuses || [];
        const containerStatuses = pod.status?.containerStatuses || [];

        // Build containers with status info
        const containers: ContainerWithStatus[] = [];

        // Add init containers
        for (const spec of (pod.spec?.initContainers || [])) {
            const status = initStatuses.find((s: any) => s.name === spec.name);
            if (status?.state?.running || status?.state?.waiting) {
                containers.push({ name: spec.name, status, isInit: true });
            }
        }

        // Add regular containers
        for (const spec of (pod.spec?.containers || [])) {
            const status = containerStatuses.find((s: any) => s.name === spec.name);
            if (status?.state?.running || status?.state?.waiting) {
                containers.push({ name: spec.name, status, isInit: false });
            }
        }

        // Fallback: if no running/waiting containers, use spec names without status
        if (containers.length === 0) {
            for (const spec of (pod.spec?.initContainers || [])) {
                containers.push({ name: spec.name, status: null, isInit: true });
            }
            for (const spec of (pod.spec?.containers || [])) {
                containers.push({ name: spec.name, status: null, isInit: false });
            }
        }

        return containers;
    };

    const handleShell = (pod: K8sPod): void => {
        const namespace = pod.metadata?.namespace;
        const podName = pod.metadata?.name;
        Logger.info("Opening shell", { namespace, pod: podName }, 'k8s');

        const containers = getContainersWithStatus(pod);

        const tabId = `${currentContext}-terminal-pod-${namespace}/${podName}`;
        // A link sets its intent just before it calls this; the tab gets it as a prop (see takePendingIntent).
        const linkIntent = podName ? takePendingIntent(intentKey(currentContext, 'shell', namespace, podName)) : undefined;
        openTab({
            id: tabId,
            context: currentContext,
            title: podName || 'Unknown Pod',
            icon: CubeIcon,
            actionLabel: 'Shell',
            keepAlive: true,
            content: (
                <PodShellTab key={pod.metadata?.uid} podUID={pod.metadata?.uid}
                    namespace={namespace!}
                    pod={podName!}
                    containers={containers}
                    context={currentContext}
                    linkIntent={linkIntent}
                />
            ),
            resourceMeta: { kind: 'Pod', name: podName, namespace, uid: pod.metadata?.uid },
        });
        Logger.info("Shell opened successfully", { namespace, pod: podName }, 'k8s');
    };

    const handleFiles = (pod: K8sPod): void => {
        if (!PodFiles) return;
        const namespace = pod.metadata?.namespace;
        const podName = pod.metadata?.name;
        Logger.info("Opening file browser", { namespace, pod: podName }, 'k8s');

        const containers = getContainersWithStatus(pod);

        // Always open tab - PodFileBrowser handles container selection inline
        const tabId = `${currentContext}-files-pod-${namespace}/${podName}`;
        const linkIntent = podName ? takePendingIntent(intentKey(currentContext, 'files', namespace, podName)) : undefined;
        openTab({
            id: tabId,
            context: currentContext,
            title: podName || 'Unknown Pod',
            icon: CubeIcon,
            actionLabel: 'Files',
            pluginId: 'pod-files',
            keepAlive: true,
            content: (
                <PluginBoundary name="Pod Files">
                    <React.Suspense fallback={<span role="status">Loading files…</span>}>
                        <PodFiles key={pod.metadata?.uid} podUID={pod.metadata?.uid ?? ''} storage={fileStorage(pod)}
                            namespace={namespace!}
                            pod={podName!}
                            containers={containers}
                            tabId={tabId}
                            tabContext={currentContext}
                            linkIntent={linkIntent}
                        />
                    </React.Suspense>
                </PluginBoundary>
            ),
            resourceMeta: { kind: 'Pod', name: podName, namespace, uid: pod.metadata?.uid },
        });
    };

    const handleEditYaml = (pod: K8sPod): void => {
        Logger.info("Opening YAML editor", { namespace: pod.metadata.namespace, pod: pod.metadata.name }, 'k8s');
        const tabId = `yaml-pod-${currentContext}-${pod.metadata.namespace}/${pod.metadata.name}`;
        openTab({
            id: tabId,
            title: pod.metadata.name,
            icon: CubeIcon,
            actionLabel: 'Edit',
            content: (
                <YamlEditor
                    resourceType="pod"
                    namespace={pod.metadata.namespace}
                    resourceName={pod.metadata.name}
                    onClose={() => closeTab(tabId)}
                    tabContext={currentContext}
                />
            ),
            resourceMeta: { kind: 'Pod', name: pod.metadata.name, namespace: pod.metadata.namespace },
        });
    };

    const handleShowDependencies = (pod: K8sPod): void => {
        Logger.info("Opening dependency graph", { namespace: pod.metadata.namespace, pod: pod.metadata.name }, 'k8s');
        const tabId = `deps-pod-${currentContext}-${pod.metadata.namespace}/${pod.metadata.name}`;
        openTab({
            id: tabId,
            title: pod.metadata.name,
            icon: CubeIcon,
            actionLabel: 'Deps',
            content: (
                <DependencyGraph
                    tabContext={currentContext}
                    resourceType="pod"
                    namespace={pod.metadata.namespace}
                    resourceName={pod.metadata.name}
                    onClose={() => closeTab(tabId)}
                />
            ),
            resourceMeta: { kind: 'Pod', name: pod.metadata.name, namespace: pod.metadata.namespace },
        });
    };

    const handleShowDetails = (pod: K8sPod): void => {
        Logger.info("Opening pod details", { namespace: pod.metadata.namespace, pod: pod.metadata.name }, 'k8s');
        const tabId = `details-pod-${currentContext}-${pod.metadata.namespace}/${pod.metadata.name}`;
        openTab({
            id: tabId,
            title: `${pod.metadata.name}`,
            icon: CubeIcon,
            content: (
                <PodDetails
                    pod={pod}
                    tabContext={currentContext}
                />
            ),
            resourceMeta: { kind: 'Pod', name: pod.metadata.name, namespace: pod.metadata.namespace },
        });
    };

    const handleDelete = (namespace: string, name: string, isTerminating: boolean = false, uid: string = ''): void => {
        const actionType = isTerminating ? 'Force Delete' : 'Delete';
        Logger.info(`Action: ${actionType} Pod`, { namespace, name, context: currentContext }, 'k8s');

        openModal({
            title: `${actionType} Pod ${name}?`,
            content: isTerminating
                ? `Are you sure you want to force delete pod "${name}"? This will immediately remove the pod without waiting for graceful termination.`
                : `Are you sure you want to delete pod "${name}"?`,
            confirmText: actionType,
            confirmStyle: 'danger',
            onConfirm: async () => {
                try {
                    const checkedUid = selectedUid({ metadata: { uid } });
                    if (isTerminating) {
                        await (checkedUid ? ForceDeletePodWithUID(namespace, name, checkedUid) : ForceDeletePod(namespace, name));
                    } else {
                        await (checkedUid ? DeleteObjectWithUID('Pod', namespace, name, checkedUid) : DeletePod(namespace, name));
                    }
                    Logger.info(`Pod ${actionType.toLowerCase()}d successfully`, { namespace, name }, 'k8s');
                    closeModal();
                } catch (err: any) {
                    if (isReplacedError(err)) {
                        closeModal();
                        addNotification({ type: 'warning', title: 'Pod not deleted', message: String(err.message || err) });
                        return;
                    }
                    Logger.error(`Failed to ${actionType.toLowerCase()} pod`, err, 'k8s');
                    addNotification({ type: 'error', title: `Failed to ${actionType.toLowerCase()} pod`, message: String(err) });
                }
            }
        });
    };

    const handleEvict = async (pod: K8sPod): Promise<void> => {
        const namespace = pod.metadata?.namespace;
        const name = pod.metadata?.name;
        if (!namespace || !name) return;
        const uid = selectedUid(pod);

        Logger.info("Action: Evict Pod", { namespace, name, context: currentContext }, 'k8s');

        let info: { category?: string; ownerKind?: string; ownerName?: string };
        try {
            info = await GetPodEvictionInfo(namespace, name);
        } catch (err: any) {
            Logger.error("Failed to get pod eviction info", err, 'k8s');
            addNotification({ type: 'error', title: 'Failed to get eviction info', message: String(err) });
            return;
        }

        const ownerLabel = info.ownerKind ? `${info.ownerKind}/${info.ownerName}` : '';
        const doEvict = async () => {
            closeModal();
            try {
                await (uid ? EvictPodWithUID(namespace, name, uid) : EvictPod(namespace, name));
                Logger.info("Pod evicted successfully", { namespace, name }, 'k8s');
                addNotification({ type: 'success', message: `Pod "${name}" evicted` });
            } catch (err: any) {
                if (isReplacedError(err)) {
                    addNotification({ type: 'warning', title: 'Pod not evicted', message: String(err.message || err) });
                    return;
                }
                Logger.error("Failed to evict pod", err, 'k8s');
                addNotification({ type: 'error', title: 'Eviction failed', message: String(err) });
            }
        };

        if (info.category === 'daemon') {
            openModal({
                title: `Cannot Evict "${name}"`,
                content: (
                    <div className="text-sm text-gray-300 space-y-2">
                        <p>Managed by <span className="font-medium text-white">{ownerLabel}</span>. Evicting will just respawn it on this node.</p>
                    </div>
                ),
            });
        } else if (info.category === 'killable') {
            const desc = info.ownerKind === 'Job' ? 'a Job pod' : 'a standalone pod';
            openModal({
                title: `Kill Pod "${name}"?`,
                content: (
                    <div className="text-sm text-gray-300 space-y-2">
                        <p>This is {desc}. It will <span className="font-medium text-red-400">NOT</span> be rescheduled.</p>
                    </div>
                ),
                confirmText: 'Kill',
                confirmStyle: 'danger',
                onConfirm: doEvict,
            });
        } else {
            openModal({
                title: `Evict Pod "${name}"?`,
                content: (
                    <div className="text-sm text-gray-300 space-y-2">
                        <p>Managed by <span className="font-medium text-white">{ownerLabel}</span>. A new pod will be scheduled on another node.</p>
                    </div>
                ),
                confirmText: 'Evict',
                onConfirm: doEvict,
            });
        }
    };

    // Kubikles links open these tabs through the same handlers (logs: PodList, for the siblings).
    useLinkOpener(viewForKind('Pod'), 'details', handleShowDetails);
    useLinkOpener(viewForKind('Pod'), 'edit', handleEditYaml);
    useLinkOpener(viewForKind('Pod'), 'deps', handleShowDependencies);
    useLinkOpener(viewForKind('Pod'), 'shell', handleShell);
    useLinkOpener(viewForKind('Pod'), 'files', PodFiles ? handleFiles : null);

    return {
        openLogs,
        handleShell,
        handleFiles,
        handleEditYaml,
        handleShowDependencies,
        handleShowDetails,
        handleDelete,
        handleEvict
    };
};
