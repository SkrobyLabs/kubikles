import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, TrashIcon } from '@heroicons/react/24/outline';

export default function ClusterRoleBindingActionsMenu({ clusterRoleBinding, isOpen, menuPosition, onOpenChange, onEditYaml, onDelete }: any) {
    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={clusterRoleBinding.metadata?.name} namespace={clusterRoleBinding.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(clusterRoleBinding)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit YAML
            </button>
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(clusterRoleBinding)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
