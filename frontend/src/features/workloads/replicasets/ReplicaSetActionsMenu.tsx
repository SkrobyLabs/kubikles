import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, TrashIcon, DocumentTextIcon, ShareIcon, ArrowsPointingOutIcon } from '@heroicons/react/24/outline';
import ComparisonMenuItems from '~/components/shared/ComparisonMenuItems';

export default function ReplicaSetActionsMenu({ replicaSet, isOpen, menuPosition, onOpenChange, onEditYaml, onShowDependencies, onDelete, onViewLogs, onScale }: any) {
    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={replicaSet.metadata?.name} namespace={replicaSet.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewLogs(replicaSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <DocumentTextIcon className="h-4 w-4" />
                View Logs
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(replicaSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDependencies(replicaSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ShareIcon className="h-4 w-4" />
                Dependencies
            </button>
            {onScale && (
                <button
                    onClick={(e) => { e.stopPropagation(); handleAction(() => onScale(replicaSet)); }}
                    className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
                >
                    <ArrowsPointingOutIcon className="h-4 w-4" />
                    Scale
                </button>
            )}
            <ComparisonMenuItems
                kind="replicaset"
                namespace={replicaSet.metadata?.namespace}
                name={replicaSet.metadata?.name}
                onAction={() => onOpenChange(false)}
            />
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(replicaSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
