import { deleteChecked, isReplacedError, selectedUid } from '~/utils/checkedDelete';
import React from 'react';
import { useBaseResourceActions, BaseResourceActionsReturn } from '~/hooks/useBaseResourceActions';
import { DeleteJob, ListPods } from 'wailsjs/go/main/App';
import JobDetails from '~/components/shared/JobDetails';
import { DeferredLogViewer, ResolvedLogViewerProps } from '~/components/shared/log-viewer';
import { resolveLogTargetFromPods } from '~/components/shared/log-viewer/logTarget';
import Logger from '~/utils/Logger';
import { K8sJob } from '~/types/k8s';
import { useLinkOpener } from '~/lib/links/openers';
import { viewForKind } from '~/lib/links/kinds';

interface JobActionsReturn extends BaseResourceActionsReturn<K8sJob> {
    handleDelete: (job: K8sJob) => void;
    handleViewLogs: (job: K8sJob) => void;
}

export const useJobActions = (onRefresh?: () => void): any => {
    const {
        handleShowDetails,
        handleEditYaml,
        handleShowDependencies,
        openTab,
        openModal,
        closeModal,

        addNotification,
        currentContext,
    } = useBaseResourceActions({
        resourceType: 'job',
        resourceLabel: 'Job',
        DetailsComponent: JobDetails,
        detailsPropName: 'job',
    });

    const handleDelete = (job: K8sJob): void => {
        const namespace = job.metadata.namespace!;
        Logger.info("Delete Job requested", { namespace, name: job.metadata.name }, 'k8s');
        openModal({
            title: 'Confirm Delete',
            content: `Are you sure you want to delete job "${job.metadata.name}"?`,
            onConfirm: async () => {
                try {
                    await deleteChecked('job', namespace, job.metadata.name, selectedUid(job), () => DeleteJob(namespace, job.metadata.name));
                    Logger.info("Job deleted successfully", { namespace, name: job.metadata.name }, 'k8s');
                    closeModal();
                    if (onRefresh) onRefresh();
                } catch (err: any) {
                    if (isReplacedError(err)) {
                        closeModal();
                        addNotification({ type: 'warning', title: 'Job not deleted', message: String(err.message || err) });
                        return;
                    }
                    Logger.error("Failed to delete Job", err, 'k8s');
                    addNotification({ type: 'error', title: 'Failed to delete job', message: String(err.message || err) });
                }
            }
        });
    };

    const handleViewLogs = (job: K8sJob): void => {
        const namespace = job.metadata.namespace!;
        Logger.info("View logs for Job", { namespace, name: job.metadata.name }, 'k8s');
        const refreshToken = Date.now();

        openTab({
            id: `logs-job-${currentContext}-${namespace}/${job.metadata.name}`,
            title: `Logs: ${job.metadata.name}`,
            keepAlive: true,
            content: (
                <DeferredLogViewer
                    refreshToken={refreshToken}
                    resolve={async (): Promise<ResolvedLogViewerProps | null> => {
                        const allPods = await ListPods('', namespace);
                        const jobPods = allPods.filter((pod: any) =>
                            pod.metadata?.labels?.['job-name'] === job.metadata.name
                        );

                        if (jobPods.length === 0) return null;

                        return resolveLogTargetFromPods(namespace, jobPods, job.metadata.name);
                    }}
                    tabContext={currentContext}
                />
            ),
            resourceMeta: { kind: 'Job', name: job.metadata.name, namespace },
        });
    };

    // Kubikles links open the logs tab of a Job through the same handler.
    useLinkOpener(viewForKind('Job'), 'logs', handleViewLogs);

    return {
        handleShowDetails,
        handleEditYaml,
        handleShowDependencies,
        handleDelete,
        handleViewLogs
    };
};
