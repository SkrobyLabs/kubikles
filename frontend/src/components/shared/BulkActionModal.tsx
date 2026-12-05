import React, { useState, useEffect, useCallback, useRef } from 'react';
import { XMarkIcon, ChevronDownIcon, ChevronRightIcon, ClipboardIcon, CheckIcon, ArrowDownTrayIcon, ExclamationTriangleIcon, ArrowPathIcon, PauseIcon, PlayIcon } from '@heroicons/react/24/outline';

/**
 * BulkActionModal - Modal for bulk action confirmation and progress
 *
 * States:
 * - confirmation: Shows list of resources and asks for confirmation
 * - inProgress: Shows progress bar and status updates
 * - complete: Shows final status with expandable details
 *
 * @param {Object} props
 * @param {boolean} props.isOpen - Whether the modal is open
 * @param {Function} props.onClose - Called when modal is closed
 * @param {string} props.action - Action type ('delete', 'restart', etc.)
 * @param {string} props.actionLabel - Human-readable action label (e.g., 'Delete', 'Restart')
 * @param {Array} props.items - Array of items to act on
 * @param {Function} props.onConfirm - Called when action is confirmed, receives items array and delayMs
 * @param {Function} props.onExportYaml - Optional callback to export YAML backup before action
 * @param {Object} props.progress - Progress state { current, total, status: 'idle'|'inProgress'|'complete', results: [{name, namespace, success, message}] }
 */
export default function BulkActionModal({
    isOpen,
    onClose,
    action,
    actionLabel,
    items = [],
    onConfirm,
    onPause,
    onResume,
    onExportYaml,
    progress = { current: 0, total: 0, status: 'idle', results: [] },
}: {
    isOpen: boolean;
    onClose: () => void;
    action: string;
    actionLabel: string;
    items?: any[];
    onConfirm: (items: any[], delayMs: number) => void;
    onPause?: () => void;
    onResume?: () => void;
    onExportYaml?: ((items: any[], opts: any) => Promise<void>) | null;
    progress?: any;
}) {
    const [detailsExpanded, setDetailsExpanded] = useState(false);
    const [copied, setCopied] = useState(false);
    const [backupProgress, setBackupProgress] = useState({ status: 'idle', current: 0, total: 0 });
    const [delaySeconds, setDelaySeconds] = useState(0);
    const backupAbortRef = useRef<any>(null);
    const modalRef = useRef<HTMLDivElement>(null);

    // Get action-specific styles
    const getActionStyles = () => {
        switch (action) {
            case 'delete':
                return {
                    buttonClass: 'bg-red-600 hover:bg-red-700 text-white',
                    iconClass: 'text-red-400',
                    progressClass: 'bg-red-500',
                };
            case 'restart':
                return {
                    buttonClass: 'bg-yellow-600 hover:bg-yellow-700 text-white',
                    iconClass: 'text-yellow-400',
                    progressClass: 'bg-yellow-500',
                };
            default:
                return {
                    buttonClass: 'bg-primary hover:bg-primary/90 text-white',
                    iconClass: 'text-primary',
                    progressClass: 'bg-primary',
                };
        }
    };

    const styles = getActionStyles();

    // Cancel any in-progress backup
    const cancelBackup = useCallback(() => {
        if (backupAbortRef.current) {
            backupAbortRef.current.abort();
            backupAbortRef.current = null;
        }
    }, []);

    // Handle keyboard events
    useEffect(() => {
        if (!isOpen) return;

        const handleKeyDown = (e: any) => {
            if (e.key === 'Escape') {
                cancelBackup();
                onClose();
            } else if (e.key === 'Delete' && progress.status === 'idle' && backupProgress.status !== 'inProgress') {
                onConfirm(items, delaySeconds * 1000);
            }
            // Enter does nothing (as per user request)
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose, onConfirm, items, progress.status, backupProgress.status, cancelBackup, delaySeconds]);

    // Focus trap
    useEffect(() => {
        if (isOpen && modalRef.current) {
            modalRef.current.focus();
        }
    }, [isOpen]);

    // Copy results to clipboard
    const handleCopyResults = useCallback(() => {
        const text = progress.results
            .map((r: any) => `${r.success ? 'OK' : r.skipped ? 'SKIPPED' : 'FAIL'} ${r.namespace}/${r.name}${r.message ? ': ' + r.message : ''}`)
            .join('\n');
        navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    }, [progress.results]);

    // Reset state when modal opens
    useEffect(() => {
        if (isOpen && progress.status === 'idle') {
            setDetailsExpanded(false);
            setBackupProgress({ status: 'idle', current: 0, total: 0 });
            setDelaySeconds(0);
        }
    }, [isOpen, progress.status]);

    // Handle close — also cancel backup
    const handleClose = useCallback(() => {
        cancelBackup();
        onClose();
    }, [cancelBackup, onClose]);

    // Handle backup with progress tracking
    const handleBackup = useCallback(async () => {
        if (!onExportYaml || backupProgress.status === 'inProgress') return;

        const controller = new AbortController();
        backupAbortRef.current = controller;

        setBackupProgress({ status: 'inProgress', current: 0, total: items.length });
        try {
            await onExportYaml(items, {
                onProgress: (current: number, total: number) => setBackupProgress({ status: 'inProgress', current, total }),
                signal: controller.signal,
            });
        } finally {
            backupAbortRef.current = null;
            setBackupProgress({ status: 'idle', current: 0, total: 0 });
        }
    }, [onExportYaml, items, backupProgress.status]);

    if (!isOpen) return null;

    const progressPercent = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;
    const successCount = progress.results.filter((r: any) => r.success).length;
    const skippedCount = progress.results.filter((r: any) => r.skipped).length;
    const failCount = progress.results.filter((r: any) => !r.success && !r.skipped).length;

    return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" role="dialog" aria-modal="true">
            <div
                ref={modalRef}
                tabIndex={-1}
                className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-lg max-h-[80vh] flex flex-col outline-none"
            >
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
                    <h2 className="text-lg font-semibold text-text">
                        {progress.status === 'complete'
                            ? `${actionLabel} Complete`
                            : progress.status === 'paused'
                            ? `${actionLabel} Paused`
                            : progress.status === 'inProgress'
                            ? `${actionLabel}ing...`
                            : `${actionLabel} ${items.length} ${items.length === 1 ? 'Resource' : 'Resources'}`}
                    </h2>
                    <button
                        onClick={handleClose}
                        className="p-1 hover:bg-white/10 rounded transition-colors"
                    >
                        <XMarkIcon className="h-5 w-5 text-gray-400" />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-auto p-4">
                    {progress.status === 'idle' && (
                        <>
                            {/* Warning message */}
                            <div className="flex items-start gap-3 mb-4 p-3 bg-yellow-500/10 border border-yellow-500/30 rounded-lg">
                                <ExclamationTriangleIcon className="h-5 w-5 text-yellow-400 shrink-0 mt-0.5" />
                                <div className="text-sm text-yellow-200">
                                    {action === 'delete'
                                        ? 'This action cannot be undone. The selected resources will be permanently deleted.'
                                        : `You are about to ${action} the following resources:`}
                                </div>
                            </div>

                            {/* Resource list */}
                            <div className="text-sm text-gray-400 mb-2">
                                Affected resources ({items.length}):
                            </div>
                            <div className="bg-background rounded-lg border border-border max-h-48 overflow-auto">
                                {items.map((item: any, idx: number) => (
                                    <div
                                        key={item.metadata?.uid || idx}
                                        className="px-3 py-2 border-b border-border last:border-b-0 text-sm"
                                    >
                                        <span className="text-gray-500">{item.metadata?.namespace}/</span>
                                        <span className="text-text">{item.metadata?.name}</span>
                                    </div>
                                ))}
                            </div>

                            {/* Delay slider - only for multi-item operations */}
                            {items.length > 1 && (
                                <div className="mt-4">
                                    <div className="flex items-center justify-between mb-1.5">
                                        <label className="text-sm text-gray-400">Delay between operations</label>
                                        <span className="text-sm text-gray-300 tabular-nums w-10 text-right">
                                            {delaySeconds.toFixed(1)}s
                                        </span>
                                    </div>
                                    <input
                                        type="range"
                                        min={0}
                                        max={10}
                                        step={0.5}
                                        value={delaySeconds}
                                        onChange={(e) => setDelaySeconds(parseFloat(e.target.value))}
                                        className="w-full h-1.5 bg-background rounded-full appearance-none cursor-pointer accent-primary"
                                    />
                                </div>
                            )}
                        </>
                    )}

                    {(progress.status === 'inProgress' || progress.status === 'paused') && (
                        <>
                            {/* Progress bar */}
                            <div className="mb-4">
                                <div className="flex justify-between text-sm text-gray-400 mb-1">
                                    <span>Progress</span>
                                    <span>{progress.current} / {progress.total}</span>
                                </div>
                                <div className="h-2 bg-background rounded-full overflow-hidden">
                                    <div
                                        className={`h-full ${styles.progressClass} transition-all duration-300`}
                                        style={{ width: `${progressPercent}%` }}
                                    />
                                </div>
                            </div>

                            {/* Status updates - collapsible */}
                            <button
                                onClick={() => setDetailsExpanded(!detailsExpanded)}
                                className="flex items-center gap-1 text-sm text-gray-400 hover:text-text transition-colors mb-2"
                            >
                                {detailsExpanded ? (
                                    <ChevronDownIcon className="h-4 w-4" />
                                ) : (
                                    <ChevronRightIcon className="h-4 w-4" />
                                )}
                                <span>Details ({progress.results.length})</span>
                            </button>

                            {detailsExpanded && (
                                <div className="bg-background rounded-lg border border-border max-h-48 overflow-auto">
                                    {progress.results.map((result: any, idx: number) => (
                                        <div
                                            key={idx}
                                            className="px-3 py-2 border-b border-border last:border-b-0 text-sm flex items-start gap-2"
                                        >
                                            <span className={result.success ? 'text-green-400' : result.skipped ? 'text-yellow-400' : 'text-red-400'}>
                                                {result.success ? 'OK' : result.skipped ? 'SKIPPED' : 'FAIL'}
                                            </span>
                                            <span className="text-text flex-1">
                                                {result.namespace}/{result.name}
                                                {result.message && (
                                                    <span className="text-gray-500 ml-2">- {result.message}</span>
                                                )}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}

                    {progress.status === 'complete' && (
                        <>
                            {/* Summary */}
                            <div className="flex items-center gap-4 mb-4">
                                {successCount > 0 && (
                                    <div className="flex items-center gap-2">
                                        <div className="w-3 h-3 rounded-full bg-green-500" />
                                        <span className="text-sm text-gray-300">{successCount} succeeded</span>
                                    </div>
                                )}
                                {skippedCount > 0 && (
                                    <div className="flex items-center gap-2" title="Replaced by a different object since it was selected; nothing was changed">
                                        <div className="w-3 h-3 rounded-full bg-yellow-500" />
                                        <span className="text-sm text-gray-300">{skippedCount} skipped (replaced since selected)</span>
                                    </div>
                                )}
                                {failCount > 0 && (
                                    <div className="flex items-center gap-2">
                                        <div className="w-3 h-3 rounded-full bg-red-500" />
                                        <span className="text-sm text-gray-300">{failCount} failed</span>
                                    </div>
                                )}
                            </div>

                            {/* Results - collapsible */}
                            <div className="flex items-center justify-between mb-2">
                                <button
                                    onClick={() => setDetailsExpanded(!detailsExpanded)}
                                    className="flex items-center gap-1 text-sm text-gray-400 hover:text-text transition-colors"
                                >
                                    {detailsExpanded ? (
                                        <ChevronDownIcon className="h-4 w-4" />
                                    ) : (
                                        <ChevronRightIcon className="h-4 w-4" />
                                    )}
                                    <span>Details ({progress.results.length})</span>
                                </button>

                                {/* Copy button */}
                                <button
                                    onClick={handleCopyResults}
                                    className="flex items-center gap-1 text-sm text-gray-400 hover:text-text transition-colors"
                                    title="Copy results to clipboard"
                                >
                                    {copied ? (
                                        <>
                                            <CheckIcon className="h-4 w-4 text-green-400" />
                                            <span className="text-green-400">Copied</span>
                                        </>
                                    ) : (
                                        <>
                                            <ClipboardIcon className="h-4 w-4" />
                                            <span>Copy</span>
                                        </>
                                    )}
                                </button>
                            </div>

                            {detailsExpanded && (
                                <div className="bg-background rounded-lg border border-border max-h-48 overflow-auto">
                                    {progress.results.map((result: any, idx: number) => (
                                        <div
                                            key={idx}
                                            className="px-3 py-2 border-b border-border last:border-b-0 text-sm flex items-start gap-2"
                                        >
                                            <span className={result.success ? 'text-green-400' : result.skipped ? 'text-yellow-400' : 'text-red-400'}>
                                                {result.success ? 'OK' : result.skipped ? 'SKIPPED' : 'FAIL'}
                                            </span>
                                            <span className="text-text flex-1">
                                                {result.namespace}/{result.name}
                                                {result.message && (
                                                    <span className="text-gray-500 ml-2">- {result.message}</span>
                                                )}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between px-4 py-3 border-t border-border shrink-0">
                    {progress.status === 'idle' ? (
                        <>
                            <div className="flex items-center gap-2">
                                {onExportYaml && backupProgress.status === 'inProgress' ? (
                                    <div className="flex items-center gap-3">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <ArrowPathIcon className="h-4 w-4 animate-spin text-gray-400 shrink-0" />
                                            <span className="text-sm text-gray-300 tabular-nums">
                                                <span className="inline-block text-right" style={{ width: `${String(backupProgress.total).length}ch` }}>
                                                    {backupProgress.current}
                                                </span>
                                                {' / '}{backupProgress.total}
                                            </span>
                                            <div className="w-24 h-1.5 bg-background rounded-full overflow-hidden">
                                                <div
                                                    className="h-full bg-primary rounded-full"
                                                    style={{ width: `${backupProgress.total > 0 ? Math.round((backupProgress.current / backupProgress.total) * 100) : 0}%` }}
                                                />
                                            </div>
                                        </div>
                                        <button
                                            onClick={cancelBackup}
                                            className="px-2 py-1 text-xs text-gray-400 hover:text-text hover:bg-white/10 rounded transition-colors"
                                        >
                                            Cancel
                                        </button>
                                    </div>
                                ) : onExportYaml ? (
                                    <button
                                        onClick={handleBackup}
                                        className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded transition-colors text-gray-300 hover:text-text hover:bg-white/10"
                                        title="Download YAML backup before action"
                                    >
                                        <ArrowDownTrayIcon className="h-4 w-4" />
                                        <span>Backup YAML</span>
                                    </button>
                                ) : undefined}
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    onClick={handleClose}
                                    className="px-4 py-1.5 text-sm text-gray-300 hover:text-text hover:bg-white/10 rounded transition-colors"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={() => onConfirm(items, delaySeconds * 1000)}
                                    disabled={backupProgress.status === 'inProgress'}
                                    className={`px-4 py-1.5 text-sm rounded transition-colors ${
                                        backupProgress.status === 'inProgress'
                                            ? 'bg-gray-600 text-gray-400 cursor-not-allowed'
                                            : styles.buttonClass
                                    }`}
                                >
                                    {actionLabel}
                                </button>
                            </div>
                        </>
                    ) : (progress.status === 'inProgress' || progress.status === 'paused') ? (
                        <div className="w-full flex items-center justify-between">
                            <div className="text-sm text-gray-400">
                                {progress.status === 'paused'
                                    ? 'Paused'
                                    : delaySeconds > 0
                                    ? `Please wait... (${delaySeconds.toFixed(1)}s delay between operations)`
                                    : 'Please wait...'}
                            </div>
                            {onPause && onResume && (
                                progress.status === 'paused' ? (
                                    <button
                                        onClick={onResume}
                                        className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded transition-colors text-gray-300 hover:text-text hover:bg-white/10 border border-border"
                                    >
                                        <PlayIcon className="h-4 w-4" />
                                        <span>Resume</span>
                                    </button>
                                ) : (
                                    <button
                                        onClick={onPause}
                                        className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded transition-colors text-gray-300 hover:text-text hover:bg-white/10 border border-border"
                                    >
                                        <PauseIcon className="h-4 w-4" />
                                        <span>Pause</span>
                                    </button>
                                )
                            )}
                        </div>
                    ) : (
                        <div className="w-full flex justify-end">
                            <button
                                onClick={onClose}
                                className="px-4 py-1.5 text-sm bg-surface border border-border hover:bg-white/10 rounded transition-colors text-text"
                            >
                                Close
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
