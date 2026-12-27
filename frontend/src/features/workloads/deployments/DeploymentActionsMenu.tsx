import RowActions from '~/components/shared/RowActions';
import { PencilSquareIcon, ArrowPathIcon, TrashIcon, DocumentTextIcon, ShareIcon, ArrowsPointingOutIcon } from '@heroicons/react/24/outline';
import ComparisonMenuItems from '~/components/shared/ComparisonMenuItems';
import type { K8sDeployment } from '~/types/k8s';

interface MenuPosition {
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
}

interface DeploymentActionsMenuProps {
    deployment: K8sDeployment;
    isOpen: boolean;
    menuPosition: MenuPosition;
    onOpenChange: (isOpen: boolean, buttonEl?: HTMLElement | null) => void;
    onEditYaml: (deployment: K8sDeployment) => void;
    onShowDependencies: (deployment: K8sDeployment) => void;
    onRestart: (deployment: K8sDeployment) => void;
    onDelete: (deployment: K8sDeployment) => void;
    onViewLogs: (deployment: K8sDeployment) => void;
    onScale?: (deployment: K8sDeployment) => void;
}

export default function DeploymentActionsMenu({
    deployment,
    isOpen,
    menuPosition,
    onOpenChange,
    onEditYaml,
    onShowDependencies,
    onRestart,
    onDelete,
    onViewLogs,
    onScale
}: DeploymentActionsMenuProps) {
    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={deployment.metadata.name} namespace={deployment.metadata?.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewLogs(deployment)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <DocumentTextIcon className="h-4 w-4" />
                View Logs
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onEditYaml(deployment)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <PencilSquareIcon className="h-4 w-4" />
                Edit
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onShowDependencies(deployment)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ShareIcon className="h-4 w-4" />
                Dependencies
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onRestart(deployment)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ArrowPathIcon className="h-4 w-4" />
                Restart
            </button>
            {onScale && (
                <button
                    onClick={(e) => { e.stopPropagation(); handleAction(() => onScale(deployment)); }}
                    className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
                >
                    <ArrowsPointingOutIcon className="h-4 w-4" />
                    Scale
                </button>
            )}
            <ComparisonMenuItems
                kind="deployment"
                namespace={deployment.metadata?.namespace}
                name={deployment.metadata?.name}
                onAction={() => onOpenChange(false)}
            />
            <div className="h-px bg-surface-hover my-1" />
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onDelete(deployment)); }}
                className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
            >
                <TrashIcon className="h-4 w-4" />
                Delete
            </button>
        </RowActions>
    );
}
