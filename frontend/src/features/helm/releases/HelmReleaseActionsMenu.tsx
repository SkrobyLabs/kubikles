import { usePluginPermission } from '~/plugins/PluginHost';
import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    EllipsisVerticalIcon,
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
    const buttonRef = useRef<any>(null);
    const menuRef = useRef<any>(null);

    useEffect(() => {
        if (!isOpen) return;

        const handleClickOutside = (event: any) => {
            if (buttonRef.current && !buttonRef.current.contains(event.target) &&
                menuRef.current && !menuRef.current.contains(event.target)) {
                onOpenChange(false);
            }
        };

        const anchor = buttonRef.current?.getBoundingClientRect();
        const handleScroll = () => {
            const next = buttonRef.current?.getBoundingClientRect();
            if (next?.top !== anchor?.top || next?.left !== anchor?.left) onOpenChange(false);
        };

        document.addEventListener('mousedown', handleClickOutside);
        window.addEventListener('scroll', handleScroll, true);

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            window.removeEventListener('scroll', handleScroll, true);
        };
    }, [isOpen, onOpenChange]);

    const toggleMenu = (e: any) => {
        e.stopPropagation();
        onOpenChange(!isOpen, buttonRef.current);
    };

    const handleAction = (action: any) => {
        onOpenChange(false);
        action();
    };

    const menu = (
        <div
            ref={menuRef}
            className="w-48 bg-surface-light border border-border rounded-md shadow-lg py-1"
            style={{ position: 'fixed', top: menuPosition.top === undefined ? undefined : `${menuPosition.top}px`, bottom: menuPosition.bottom === undefined ? undefined : `${menuPosition.bottom}px`, left: `${menuPosition.left}px`, maxHeight: `${menuPosition.maxHeight}px`, overflowY: 'auto', zIndex: 99999 }}
            onClick={(e) => e.stopPropagation()}
        >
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
        </div>
    );

    return (
        <>
            <button
                aria-label={`Actions for ${release.name}`}
                ref={buttonRef}
                onClick={toggleMenu}
                className="p-1 rounded-full hover:bg-white/10 text-gray-400 hover:text-white transition-colors"
            >
                <EllipsisVerticalIcon className="h-5 w-5" />
            </button>
            {isOpen && createPortal(menu, document.body)}
        </>
    );
}
