import React from 'react';
import { useBaseResourceActions, BaseResourceActionsReturn } from '~/hooks/useBaseResourceActions';
import { DeleteDaemonSet, RestartDaemonSet, ListPods } from 'wailsjs/go/main/App';
import DaemonSetDetails from '~/components/shared/DaemonSetDetails';
import { DeferredLogViewer, ResolvedLogViewerProps } from '~/components/shared/log-viewer';
import { resolveLogTargetFromPods } from '~/components/shared/log-viewer/logTarget';
import Logger from '~/utils/Logger';
import { K8sDaemonSet } from '~/types/k8s';
import { useLinkOpener } from '~/lib/links/openers';
import { viewForKind } from '~/lib/links/kinds';

interface DaemonSetActionsReturn extends BaseResourceActionsReturn<K8sDaemonSet> {
    handleRestart: (daemonSet: K8sDaemonSet) => Promise<void>;
    handleDelete: (daemonSet: K8sDaemonSet) => void;
    handleViewLogs: (daemonSet: K8sDaemonSet) => void;
}

export const useDaemonSetActions = (): any => {
    const {
        handleShowDetails,
        handleEditYaml,
        handleShowDependencies,
        createDeleteHandler,
        openTab,

        addNotification,
        currentContext,
    } = useBaseResourceActions({
        resourceType: 'daemonset',
        resourceLabel: 'DaemonSet',
        DetailsComponent: DaemonSetDetails,
        detailsPropName: 'daemonSet',
    });

    const handleRestart = async (daemonSet: K8sDaemonSet): Promise<void> => {
        Logger.info("Restart DaemonSet requested", { namespace: daemonSet.metadata.namespace, name: daemonSet.metadata.name }, 'k8s');
        try {
            await RestartDaemonSet(daemonSet.metadata.namespace, daemonSet.metadata.name);
            Logger.info("DaemonSet restarted successfully", { name: daemonSet.metadata.name }, 'k8s');
        } catch (err: any) {
            Logger.error("Failed to restart DaemonSet", err, 'k8s');
            addNotification({ type: 'error', title: 'Failed to restart daemonset', message: String(err.message || err) });
        }
    };

    const handleDelete = createDeleteHandler(
        async (daemonSet: any): Promise<void> => {
            await DeleteDaemonSet(daemonSet.metadata.namespace, daemonSet.metadata.name);
        },
        { confirmMessage: 'Are you sure you want to delete this daemonset? This will also delete all associated pods.' }
    );

    const handleViewLogs = (daemonSet: K8sDaemonSet): void => {
        Logger.info("View logs for DaemonSet", { namespace: daemonSet.metadata.namespace, name: daemonSet.metadata.name }, 'k8s');
        const namespace = daemonSet.metadata.namespace!;
        const refreshToken = Date.now();

        openTab({
            id: `logs-daemonset-${currentContext}-${namespace}/${daemonSet.metadata.name}`,
            title: `Logs: ${daemonSet.metadata.name}`,
            keepAlive: true,
            content: (
                <DeferredLogViewer
                    refreshToken={refreshToken}
                    resolve={async (): Promise<ResolvedLogViewerProps | null> => {
                        const allPods = await ListPods('', namespace);
                        const daemonSetPods = allPods.filter((pod: any) => {
                            const ownerRefs = pod.metadata?.ownerReferences || [];
                            return ownerRefs.some((ref: any) =>
                                ref.kind === 'DaemonSet' && ref.name === daemonSet.metadata.name
                            );
                        });

                        if (daemonSetPods.length === 0) return null;

                        return resolveLogTargetFromPods(namespace, daemonSetPods, daemonSet.metadata.name);
                    }}
                    tabContext={currentContext}
                />
            ),
            resourceMeta: { kind: 'DaemonSet', name: daemonSet.metadata.name, namespace },
        });
    };

    // Kubikles links open the logs tab of a DaemonSet through the same handler.
    useLinkOpener(viewForKind('DaemonSet'), 'logs', handleViewLogs);

    return {
        handleShowDetails,
        handleEditYaml,
        handleShowDependencies,
        handleRestart,
        handleDelete,
        handleViewLogs
    };
};
