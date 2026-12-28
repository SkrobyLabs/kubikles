import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, ArrowPathIcon, TrashIcon, DocumentTextIcon, ShareIcon } from '@heroicons/react/24/outline';
import ComparisonMenuItems from '~/components/shared/ComparisonMenuItems';

export default function DaemonSetActionsMenu({ daemonSet, isOpen, menuPosition, onOpenChange, onEditYaml, onShowDependencies, onRestart, onDelete, onViewLogs }: any) {
    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={daemonSet.metadata?.name} namespace={daemonSet.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewLogs(daemonSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <DocumentTextIcon className="h-4 w-4" />
                View Logs
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(daemonSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDependencies(daemonSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ShareIcon className="h-4 w-4" />
                Dependencies
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onRestart(daemonSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ArrowPathIcon className="h-4 w-4" />
                Restart
            </button>
            <ComparisonMenuItems
                kind="daemonset"
                namespace={daemonSet.metadata?.namespace}
                name={daemonSet.metadata?.name}
                onAction={() => onOpenChange(false)}
            />
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(daemonSet)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
