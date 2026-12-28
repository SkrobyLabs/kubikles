import { usePluginPermission } from '~/plugins/PluginHost';
import RowActions from '~/components/shared/RowActions';
import {
    DocumentTextIcon,
    TrashIcon,
    ArrowUturnLeftIcon,
    ClockIcon,
    InformationCircleIcon,
    ArrowUpCircleIcon,
    CheckBadgeIcon
} from '@heroicons/react/24/outline';

export default function HelmReleaseActionsMenu({
    release,
    isOpen,
    menuPosition,
    onOpenChange,
    onViewDetails,
    onViewValues,
    onViewHistory,
    onRollback,
    onUpgrade,
    onForceStatus,
    onUninstall
}: any) {
    const canWrite = usePluginPermission('helm', 'helm.releases.write');

    const handleAction = (action: () => void) => {
        onOpenChange(false);
        action();
    };

    return (
        <RowActions name={release.name} namespace={release.namespace} isOpen={isOpen}
            menuPosition={menuPosition} onOpenChange={onOpenChange}>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewDetails(release)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <InformationCircleIcon className="h-4 w-4" />
                Details
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewValues(release)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <DocumentTextIcon className="h-4 w-4" />
                View Values
            </button>
            <button
                onClick={(e) => { e.stopPropagation(); handleAction(() => onViewHistory(release)); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
            >
                <ClockIcon className="h-4 w-4" />
                View History
            </button>
            {canWrite && (
                <>
                    <div className="h-px bg-surface-hover my-1" />
                    <button
                        onClick={(e) => { e.stopPropagation(); handleAction(() => onUpgrade(release)); }}
                        className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
                    >
                        <ArrowUpCircleIcon className="h-4 w-4" />
                        Upgrade
                    </button>
                    {release.revision > 1 && (
                        <button
                            onClick={(e) => { e.stopPropagation(); handleAction(() => onRollback(release)); }}
                            className="w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-surface-hover flex items-center gap-2"
                        >
                            <ArrowUturnLeftIcon className="h-4 w-4" />
                            Rollback
                        </button>
                    )}
                    {['pending-install', 'pending-upgrade', 'pending-rollback', 'failed'].includes(release.status?.toLowerCase()) && (
                        <button
                            onClick={(e) => { e.stopPropagation(); handleAction(() => onForceStatus(release)); }}
                            className="w-full text-left px-4 py-2 text-sm text-yellow-400 hover:bg-surface-hover flex items-center gap-2"
                        >
                            <CheckBadgeIcon className="h-4 w-4" />
                            Force Deployed
                        </button>
                    )}
                    <div className="h-px bg-surface-hover my-1" />
                    <button
                        onClick={(e) => { e.stopPropagation(); handleAction(() => onUninstall(release)); }}
                        className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-surface-hover flex items-center gap-2"
                    >
                        <TrashIcon className="h-4 w-4" />
                        Uninstall
                    </button>
                </>
            )}
        </RowActions>
    );
}
