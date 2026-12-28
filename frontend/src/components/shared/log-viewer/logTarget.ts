import { getPodController } from '~/utils/k8s-helpers';
import type { K8sPod, K8sContainerStatus } from '~/types/k8s';

export interface ResolvedLogTarget {
    namespace: string;
    pod: string;
    containers: string[];
    siblingPods: string[];
    podContainerMap: Record<string, string[]>;
    ownerName?: string;
    layoutWorkload?: string;
    podCreationTime?: string;
}

// A pod may have a generated name, and its ReplicaSet changes on each rollout.
// Only remove a suffix verified by the pod's template hash. Keep bundle names separate.
export function getLogWorkload(pod: K8sPod, ownerName = ''): string {
    const controller = getPodController(pod);
    if (!controller || (ownerName && ownerName !== controller.name)) return ownerName;
    const hash = pod.metadata?.labels?.['pod-template-hash'];
    if (controller.kind === 'ReplicaSet' && hash && controller.name.endsWith('-' + hash)) {
        return controller.name.slice(0, -hash.length - 1);
    }
    return controller.name;
}

const hasRunningState = (status?: K8sContainerStatus): boolean => Boolean(status?.state?.running);

const statusByName = (statuses: K8sContainerStatus[] = []): Map<string, K8sContainerStatus> =>
    new Map(statuses.map((status) => [status.name, status]));

const unique = (values: string[]): string[] => Array.from(new Set(values.filter(Boolean)));

export const getLogContainerNames = (pod: K8sPod): string[] => {
    const initNames = (pod.spec?.initContainers || []).map((container) => container.name);
    const regularNames = (pod.spec?.containers || []).map((container) => container.name);
    const initStatuses = statusByName(pod.status?.initContainerStatuses);
    const regularStatuses = statusByName(pod.status?.containerStatuses);

    const runningRegular = regularNames.filter((name) => hasRunningState(regularStatuses.get(name)));
    const runningInit = initNames.filter((name) => hasRunningState(initStatuses.get(name)));

    return unique([
        ...runningRegular,
        ...runningInit,
        ...regularNames,
        ...initNames,
    ]);
};

const podScore = (pod: K8sPod): number => {
    if (pod.metadata?.deletionTimestamp) return -1;

    const regularStatuses = pod.status?.containerStatuses || [];
    const initStatuses = pod.status?.initContainerStatuses || [];

    if (regularStatuses.some(hasRunningState)) return 4;
    if (initStatuses.some(hasRunningState)) return 3;
    if (pod.status?.phase === 'Running') return 2;
    if (pod.status?.phase === 'Pending') return 1;

    return 0;
};

export const resolveLogTargetFromPods = (
    namespace: string,
    pods: K8sPod[],
    ownerName = '',
): ResolvedLogTarget | null => {
    if (pods.length === 0) return null;

    const sortedPods = [...pods].sort((a, b) => podScore(b) - podScore(a));
    const selectedPod = sortedPods[0];
    const podContainerMap: Record<string, string[]> = {};

    for (const pod of pods) {
        podContainerMap[pod.metadata.name] = getLogContainerNames(pod);
    }

    return {
        namespace,
        pod: selectedPod.metadata.name,
        containers: podContainerMap[selectedPod.metadata.name] || [],
        siblingPods: sortedPods.map((pod) => pod.metadata.name),
        podContainerMap,
        ownerName,
        layoutWorkload: getLogWorkload(selectedPod, ownerName),
        podCreationTime: selectedPod.metadata.creationTimestamp || '',
    };
};
