import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, TrashIcon, DocumentTextIcon, ShareIcon } from '@heroicons/react/24/outline';
import ComparisonMenuItems from '~/components/shared/ComparisonMenuItems';

export default function JobActionsMenu({ job, isOpen, menuPosition, onOpenChange, onEditYaml, onShowDependencies, onDelete, onViewLogs }: any) {
    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={job.metadata?.name} namespace={job.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewLogs(job)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <DocumentTextIcon className="h-4 w-4" />
                View Logs
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(job)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDependencies(job)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ShareIcon className="h-4 w-4" />
                Dependencies
            </button>
            <ComparisonMenuItems
                kind="job"
                namespace={job.metadata?.namespace}
                name={job.metadata?.name}
                onAction={() => onOpenChange(false)}
            />
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(job)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
