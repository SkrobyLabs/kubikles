import React, { useMemo } from 'react';
import { EllipsisVerticalIcon, CheckCircleIcon } from '@heroicons/react/24/outline';
import ResourceList from '~/components/shared/ResourceList';
import { useStableCallbacks } from '~/hooks/useStableCallbacks';
import MenuBound from '~/components/shared/MenuBound';
import BulkActionModal from '~/components/shared/BulkActionModal';
import CronJobActionsMenu from './CronJobActionsMenu';
import { useCronJobs } from '~/hooks/resources';
import { useCronJobActions } from './useCronJobActions';
import { useK8s } from '~/context';
import { useMenu } from '~/context';
import { useSelection } from '~/hooks/useSelection';
import { useBulkActions } from '~/hooks/useBulkActions';
import { DeleteCronJob, GetCronJobYaml } from 'wailsjs/go/app/App';
import { formatAge } from '~/utils/formatting';
import { calculateNextRun, cronJobSemantics } from './semantics';
import { defaultViewColumns } from '~/lib/views/viewColumns';
import { buildCronJobViewColumns, cronJobFromRow, CRONJOB_HIDDEN_BY_DEFAULT, CRONJOB_PINNED_COLUMNS } from './viewColumns';
import { useWithFullObject } from '~/hooks/useViewObject';

const CRONJOB_INITIAL_SORT = { key: 'age', direction: 'desc' };
const CRONJOB_VIEW_OPTIONS = { sort: CRONJOB_INITIAL_SORT, columns: defaultViewColumns('cronjobs', CRONJOB_HIDDEN_BY_DEFAULT) };
const NO_DATA: any[] = [];

export default function CronJobList({ isVisible }: { isVisible: boolean }) {
    const { currentContext, selectedNamespaces, setSelectedNamespaces, namespaces } = useK8s();
    const selection = useSelection();

    const {
        bulkModalProps,
        openBulkDelete,
        exportYaml,
    } = useBulkActions({
        resourceLabel: 'CronJob',
        resourceType: 'cronjobs',
        isNamespaced: true,
        deleteApi: DeleteCronJob,
        getYamlApi: GetCronJobYaml,

    });
    const { cronJobs, loading, loadState, view } = useCronJobs(currentContext, selectedNamespaces, isVisible, CRONJOB_VIEW_OPTIONS) as any;
    const { handleShowDetails, handleViewLogs, handleEditYaml, handleShowDependencies, handleRunNow, handleSuspend } = useStableCallbacks(useCronJobActions());

    const withObject = useWithFullObject(view ?? null);
    // Details need the object itself; windowed rows only carry identity and cells.
    const showDetails = useMemo(() => withObject(handleShowDetails), [withObject, handleShowDetails]);

    const formatLastRun = (lastScheduleTime: any) => {
        if (!lastScheduleTime) return 'Never';
        return formatAge(lastScheduleTime);
    };

    const columns = useMemo(() => [
        {
            key: 'name',
            label: 'Name',
            render: (item: any) => item.metadata?.name,
            getValue: cronJobSemantics.name.getValue,
            initialSort: 'asc'
        },
        {
            key: 'namespace',
            label: 'Namespace',
            render: (item: any) => item.metadata?.namespace,
            getValue: cronJobSemantics.namespace.getValue
        },
        {
            key: 'schedule',
            label: 'Schedule',
            render: (item: any) => (
                <span className="font-mono text-xs">{item.spec?.schedule || '-'}</span>
            ),
            getValue: cronJobSemantics.schedule.getValue
        },
        { key: 'timeZone', label: 'Time zone', render: (item: any) => item.spec?.timeZone || 'Controller · UTC preview',
            getValue: cronJobSemantics.timeZone.getValue },
        {
            key: 'suspend',
            label: 'Suspended',
            render: (item: any) => {
                const isSuspended = item.spec?.suspend || false;
                return isSuspended ? (
                    <CheckCircleIcon className="h-5 w-5 text-green-400" />
                ) : (
                    <span className="text-gray-500">-</span>
                );
            },
            getValue: cronJobSemantics.suspend.getValue
        },
        {
            key: 'lastRun',
            label: 'Last Run',
            render: (item: any) => formatLastRun(item.status?.lastScheduleTime),
            getValue: cronJobSemantics.lastRun.getValue
        },
        {
            key: 'nextRun',
            label: 'Next Run',
            render: (item: any) => calculateNextRun(item),
            getValue: cronJobSemantics.nextRun.getValue
        },
        {
            key: 'age',
            label: 'Age',
            render: (item: any) => formatAge(item.metadata?.creationTimestamp),
            getValue: cronJobSemantics.age.getValue
        },
        // Hidden by default columns
        {
            key: 'activeJobs',
            label: 'Active Jobs',
            defaultHidden: true,
            render: (item: any) => (item.status?.active || []).length,
            getValue: cronJobSemantics.activeJobs.getValue,
        },
        {
            key: 'concurrencyPolicy',
            label: 'Concurrency',
            defaultHidden: true,
            render: (item: any) => item.spec?.concurrencyPolicy || 'Allow',
            getValue: cronJobSemantics.concurrencyPolicy.getValue,
        },
        {
            key: 'successfulJobsLimit',
            label: 'Keep Success',
            defaultHidden: true,
            render: (item: any) => item.spec?.successfulJobsHistoryLimit ?? 3,
            getValue: cronJobSemantics.successfulJobsLimit.getValue,
        },
        {
            key: 'failedJobsLimit',
            label: 'Keep Failed',
            defaultHidden: true,
            render: (item: any) => item.spec?.failedJobsHistoryLimit ?? 1,
            getValue: cronJobSemantics.failedJobsLimit.getValue,
        },
        {
            key: 'image',
            label: 'Image',
            defaultHidden: true,
            render: (item: any) => {
                const containers = item.spec?.jobTemplate?.spec?.template?.spec?.containers || [];
                if (containers.length === 0) return '-';
                if (containers.length === 1) return <span title={containers[0].image}>{containers[0].image?.split('/').pop()}</span>;
                return <span title={containers.map((c: any) => c.image).join('\n')}>{containers.length} images</span>;
            },
            getValue: cronJobSemantics.image.getValue,
        },
        {
            key: 'actions',
            label: <EllipsisVerticalIcon className="h-5 w-5" />,
            align: 'center',
            render: (item: any) => (
                <MenuBound
                    as={CronJobActionsMenu}
                    menuId={`cronjob-${item.metadata.uid}`}
                    cronJob={item}
                    onViewLogs={() => handleViewLogs(item)}
                    onEditYaml={() => handleEditYaml(item)}
                    onShowDependencies={() => handleShowDependencies(item)}
                    onRunNow={() => handleRunNow(item)}
                    onSuspend={() => handleSuspend(item)}
                    onDelete={() => openBulkDelete([item])}
                />
            ),
            isColumnSelector: true,
            disableSort: true
        },
    ], [handleViewLogs, handleEditYaml, handleShowDependencies, handleRunNow, handleSuspend, openBulkDelete]);

    const viewColumns = useMemo(
        () => buildCronJobViewColumns({
            onViewLogs: handleViewLogs as (item: any) => void,
            onEditYaml: handleEditYaml as (item: any) => void,
            onShowDependencies: handleShowDependencies as (item: any) => void,
            onRunNow: handleRunNow as (item: any) => void,
            onSuspend: handleSuspend as (item: any) => void,
            onDelete: item => openBulkDelete([item]),
        }),
        [handleViewLogs, handleEditYaml, handleShowDependencies, handleRunNow, handleSuspend, openBulkDelete]);

    return (
        <>
            <ResourceList loadState={loadState}
                title="CronJobs"
                columns={view ? viewColumns : columns}
                source={view ?? null}
                viewPinnedColumns={CRONJOB_PINNED_COLUMNS}
                data={view ? NO_DATA : cronJobs}
                isLoading={loading}
                namespaces={namespaces}
                currentNamespace={selectedNamespaces}
                onNamespaceChange={setSelectedNamespaces}
                showNamespaceSelector={true}
                multiSelectNamespaces={true}
                initialSort={CRONJOB_INITIAL_SORT}
                resourceType="cronjobs"
                onRowClick={view ? showDetails : handleShowDetails}
                selectable={true}
                selection={selection}
                onBulkDelete={openBulkDelete}
            />
            <BulkActionModal
                {...bulkModalProps}
                action="delete"
                actionLabel="Delete"
                onExportYaml={exportYaml}
            />
        </>
    );
}
