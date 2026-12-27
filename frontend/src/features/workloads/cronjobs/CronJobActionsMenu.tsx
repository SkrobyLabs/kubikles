import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, TrashIcon, DocumentTextIcon, PlayIcon, PauseIcon, ShareIcon } from '@heroicons/react/24/outline';
import ComparisonMenuItems from '~/components/shared/ComparisonMenuItems';

export default function CronJobActionsMenu({ cronJob, isOpen, menuPosition, onOpenChange, onViewLogs, onEditYaml, onShowDependencies, onRunNow, onSuspend, onDelete }: any) {
    const isSuspended = cronJob.spec?.suspend || false;

    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={cronJob.metadata?.name} namespace={cronJob.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewLogs(cronJob)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <DocumentTextIcon className="h-4 w-4" />
                View Logs
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(cronJob)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDependencies(cronJob)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ShareIcon className="h-4 w-4" />
                Dependencies
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onRunNow(cronJob)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PlayIcon className="h-4 w-4" />
                Run Now
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onSuspend(cronJob)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                {isSuspended ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
                {isSuspended ? 'Resume' : 'Suspend'}
            </button>
            <ComparisonMenuItems
                kind="cronjob"
                namespace={cronJob.metadata?.namespace}
                name={cronJob.metadata?.name}
                onAction={() => onOpenChange(false)}
            />
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(cronJob)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
