import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, TrashIcon, InformationCircleIcon } from '@heroicons/react/24/outline';

export default function CustomResourceActionsMenu({ resource, isOpen, menuPosition, onOpenChange, onShowDetails, onEditYaml, onDelete, operatorActions = [], onOperatorAction }: any) {
    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={resource.metadata?.name} namespace={resource.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDetails(resource)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <InformationCircleIcon className="h-4 w-4" />
                View Details
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(resource)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit YAML
            </button>
            {operatorActions.map((action: any) => <button key={action.id}
                onClick={(e) => { e.stopPropagation(); handleAction(() => onOperatorAction(action, resource)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover"
            >{action.label}</button>)}
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(resource)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
