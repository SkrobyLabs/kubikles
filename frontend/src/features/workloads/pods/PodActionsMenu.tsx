import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, DocumentTextIcon, CommandLineIcon, TrashIcon, ShareIcon, InformationCircleIcon, SignalIcon, FolderIcon, ArrowRightStartOnRectangleIcon } from '@heroicons/react/24/outline';
import ComparisonMenuItems from '~/components/shared/ComparisonMenuItems';
import { usePlugins } from '~/plugins/PluginHost';

export default function PodActionsMenu({ pod, isOpen, menuPosition, onOpenChange, onLogs, onEditYaml, onShowDependencies, onShowDetails, onDelete, onForceDelete, onEvict, onShell, onFiles, onPortForward }: any) {
    const hasFiles = usePlugins().active.some(plugin => plugin.id === 'pod-files' && plugin.PodFiles);

    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    const isTerminating = pod.metadata.deletionTimestamp;
    const isTerminal = pod.status?.phase === 'Succeeded' || pod.status?.phase === 'Failed';
    const canEvict = onEvict && !isTerminating && !isTerminal;

    return (
        <RowActions name={pod.metadata?.name} namespace={pod.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDetails(pod)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <InformationCircleIcon className="h-4 w-4" />
                Details
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onLogs(pod)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <DocumentTextIcon className="h-4 w-4" />
                View Logs
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(pod)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDependencies(pod)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ShareIcon className="h-4 w-4" />
                Dependencies
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShell(pod)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <CommandLineIcon className="h-4 w-4" />
                Shell
            </button>
            {hasFiles && (
                <button
                    onClick={(e) => { e.stopPropagation(); handleAction(() => onFiles(pod)); }}
                    className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
                >
                    <FolderIcon className="h-4 w-4" />
                    Files
                </button>
            )}
            {onPortForward && (
                <button
                    onClick={(e) => { e.stopPropagation(); handleAction(() => onPortForward(pod)); }}
                    className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
                >
                    <SignalIcon className="h-4 w-4" />
                    Port Forward
                </button>
            )}
            <ComparisonMenuItems
                kind="pod"
                namespace={pod.metadata?.namespace}
                name={pod.metadata?.name}
                onAction={() => onOpenChange(false)}
            />
            <div className="h-px bg-surface-hover my-1" />
            {canEvict && (
                <button
                    onClick={(e) => { e.stopPropagation(); handleAction(() => onEvict(pod)); }}
                    className="w-full text-left px-4 py-2 text-sm text-orange-400 hover:text-orange-300 hover:bg-orange-500/10 flex items-center gap-2"
                >
                    <ArrowRightStartOnRectangleIcon className="h-4 w-4" />
                    Evict
                </button>
            )}
            <button
                onClick={(e) => {
                    e.stopPropagation();
                    if (isTerminating) {
                        handleAction(() => onForceDelete(pod));
                    } else {
                        handleAction(() => onDelete(pod));
                    }
                }}
                className={`w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 transition-colors ${isTerminating ? 'text-red-500 font-semibold' : 'text-red-400'}`}
            >
                <TrashIcon className="h-4 w-4" />
                {isTerminating ? 'Force Delete' : 'Delete'}
            </button>
        </RowActions>
    );
}
