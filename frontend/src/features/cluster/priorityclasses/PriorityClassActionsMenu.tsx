import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, ShareIcon, TrashIcon } from '@heroicons/react/24/outline';

export default function PriorityClassActionsMenu({ priorityClass, isOpen, menuPosition, onOpenChange, onEditYaml, onShowDependencies, onDelete }: any) {
    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={priorityClass.metadata?.name} namespace={priorityClass.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(priorityClass)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDependencies(priorityClass)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ShareIcon className="h-4 w-4" />
                Dependencies
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(priorityClass)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
