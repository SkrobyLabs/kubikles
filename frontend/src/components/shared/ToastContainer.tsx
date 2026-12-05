import React, { useState, useCallback, memo } from 'react';
import { createPortal } from 'react-dom';
import {
    XMarkIcon,
    CheckCircleIcon,
    ExclamationTriangleIcon,
    XCircleIcon,
    InformationCircleIcon,
    ClipboardIcon,
    ClipboardDocumentCheckIcon
} from '@heroicons/react/24/outline';
import { useNotification } from '~/context';
import type { Notification } from '~/context/NotificationContext';

const typeStyles = {
    success: {
        icon: CheckCircleIcon,
        iconClass: 'text-green-400',
        borderClass: 'border-green-500/30',
        bgClass: 'bg-green-500/10'
    },
    error: {
        icon: XCircleIcon,
        iconClass: 'text-red-400',
        borderClass: 'border-red-500/30',
        bgClass: 'bg-red-500/10'
    },
    warning: {
        icon: ExclamationTriangleIcon,
        iconClass: 'text-yellow-400',
        borderClass: 'border-yellow-500/30',
        bgClass: 'bg-yellow-500/10'
    },
    info: {
        icon: InformationCircleIcon,
        iconClass: 'text-blue-400',
        borderClass: 'border-blue-500/30',
        bgClass: 'bg-blue-500/10'
    }
};

const Toast = memo(function Toast({ notification, onClose }: { notification: Notification; onClose: () => void }) {
    const [copied, setCopied] = useState(false);
    const { type = 'info', title, message, action, copyable = true } = notification;
    const styles = (typeStyles as Record<string, any>)[type] || typeStyles.info;
    const Icon = styles.icon;

    const handleCopy = useCallback(async () => {
        const text = `${title}${message ? '\n' + message : ''}`;
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (err: any) {
            console.error('Failed to copy:', err);
        }
    }, [title, message]);

    return (
        <div
            className={`
                max-w-md w-full bg-surface border ${styles.borderClass} rounded-lg shadow-lg
                transform transition-all duration-300 ease-out
                animate-slide-in
            `}
        >
            <div className={`flex items-start gap-3 p-4 ${styles.bgClass} rounded-lg`}>
                <Icon className={`h-5 w-5 ${styles.iconClass} shrink-0 mt-0.5`} />
                <div className="flex-1 min-w-0">
                    {title && (
                        <div className={`font-medium text-sm ${styles.iconClass}`}>
                            {title}
                        </div>
                    )}
                    {message && (
                        <div className="text-sm text-gray-300 mt-1 break-words whitespace-pre-wrap">
                            {message}
                        </div>
                    )}
                    {action && (
                        <div className="mt-2 flex flex-wrap gap-2">
                            {(Array.isArray(action) ? action : [action]).map(a => (
                                <button
                                    key={a.label}
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        a.onClick();
                                    }}
                                    className={`px-2 py-0.5 text-xs font-medium rounded border ${styles.borderClass} ${styles.iconClass} hover:bg-white/10 transition-colors`}
                                >
                                    {a.label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    {copyable && (
                        <button
                            type="button"
                            onClick={handleCopy}
                            className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            title="Copy to clipboard"
                            aria-label="Copy the message to the clipboard"
                        >
                            {copied ? (
                                <ClipboardDocumentCheckIcon className="h-4 w-4 text-green-400" />
                            ) : (
                                <ClipboardIcon className="h-4 w-4" />
                            )}
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                        title="Dismiss"
                        aria-label="Dismiss"
                    >
                        <XMarkIcon className="h-4 w-4" />
                    </button>
                </div>
            </div>
        </div>
    );
});

/** The words a screen reader announces for a toast. */
export function announcement(n: Pick<Notification, 'title' | 'message'>): string {
    return [n.title, n.message].filter(Boolean).join('. ');
}

export default function ToastContainer() {
    const { notifications, removeNotification } = useNotification();
    // The newest toast of each urgency. The live regions stay mounted: a region that mounts
    // together with its text is often not announced.
    const latestAlert = [...notifications].reverse().find(n => n.type === 'error');
    const latestStatus = [...notifications].reverse().find(n => n.type !== 'error');

    return createPortal(
        <>
            <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
                {latestStatus ? announcement(latestStatus) : ''}
            </div>
            <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="true">
                {latestAlert ? announcement(latestAlert) : ''}
            </div>
            {notifications.length > 0 && (
                <div className="fixed bottom-4 right-4 z-[99999] flex flex-col gap-2">
                    {notifications.map((notification) => (
                        <Toast
                            key={notification.id}
                            notification={notification}
                            onClose={() => removeNotification(notification.id)}
                        />
                    ))}
                </div>
            )}
        </>,
        document.body
    );
}
