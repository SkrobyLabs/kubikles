import RowActions from '~/components/shared/RowActions';
import {
    PencilSquareIcon,
    TrashIcon,
    NoSymbolIcon,
    CheckCircleIcon,
    CommandLineIcon
} from '@heroicons/react/24/outline';

export default function NodeActionsMenu({
    node,
    isOpen,
    menuPosition,
    onOpenChange,
    onEditYaml,
    onCordonUncordon,
    onShell,
    onDelete
}: any) {
    const isUnschedulable = node.spec?.unschedulable === true;

    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={node.metadata?.name} namespace={node.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(node)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onCordonUncordon(node)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                {isUnschedulable ? (
                    <>
                        <CheckCircleIcon className="h-4 w-4" />
                        Uncordon
                    </>
                ) : (
                    <>
                        <NoSymbolIcon className="h-4 w-4" />
                        Cordon
                    </>
                )}
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShell(node)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <CommandLineIcon className="h-4 w-4" />
                Shell
            </button>
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(node)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
