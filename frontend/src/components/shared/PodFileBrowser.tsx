import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
    ListPodFiles,
    DownloadPodFile,
    DownloadPodFolder,
    DownloadPodFiles,
    ChoosePodUpload,
    PreviewPodText,
    UploadFileToPod,
    CreatePodDirectory,
    DeletePodFile
} from 'wailsjs/go/app/App';
import { EventsOn, OnFileDrop, OnFileDropOff } from 'wailsjs/runtime/runtime';
import type { app } from 'wailsjs/go/models';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import { usePluginPermission } from '~/plugins/PluginHost';
import type { PodFilesProps } from '~/plugins/runtime';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import LinkConfirm from '~/components/links/LinkConfirm';
import { intentKey, useLinkIntent, useTabLink, type LinkIntent } from '~/lib/links/openers';
import { canChangePath, mountAt } from '~/lib/podFiles';
import { diagnosticText } from '~/utils/diagnosticText';
import { PodFileTransferReview, type ReviewedUpload, type Transfer } from './PodFileTransferReview';
import ContainerSelector from './ContainerSelector';
import SearchSelect from './SearchSelect';
import Tooltip from './Tooltip';
import {
    FolderIcon,
    DocumentIcon,
    ArrowUpTrayIcon,
    ArrowDownTrayIcon,
    ArrowPathIcon,
    FolderPlusIcon,
    TrashIcon,
    ChevronRightIcon,
    ExclamationTriangleIcon,
    HomeIcon
} from '@heroicons/react/24/outline';

// Format bytes to human readable
function formatBytes(bytes: any) {
    if (bytes === 0) return '0 B';
    if (bytes < 0) return '-';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

type FileEventTarget = { context: string; namespace: string; pod: string; container: string };

// Progress bar component
function ProgressBar({ progress }: { progress: any }) {
    if (!progress || progress.done) return null;

    const percentage = progress.totalBytes > 0
        ? Math.round((progress.bytesTransferred / progress.totalBytes) * 100)
        : null;

    return (
        <div className="absolute bottom-0 left-0 right-0 bg-surface border-t border-border p-3">
            <div className="flex items-center gap-3">
                <div className="flex-1">
                    <div className="flex justify-between text-xs text-gray-400 mb-1">
                        <span>{progress.operation === 'upload' ? 'Uploading' : 'Downloading'}: {progress.fileName}</span>
                        <span>
                            {formatBytes(progress.bytesTransferred)}
                            {progress.totalBytes > 0 && ` / ${formatBytes(progress.totalBytes)}`}
                        </span>
                    </div>
                    <div className="h-1.5 bg-background rounded-full overflow-hidden">
                        {percentage !== null ? (
                            <div
                                className="h-full bg-primary transition-all duration-150"
                                style={{ width: `${percentage}%` }}
                            />
                        ) : (
                            <div className="h-full bg-primary animate-pulse" style={{ width: '100%' }} />
                        )}
                    </div>
                </div>
                {percentage !== null && (
                    <span className="text-xs text-gray-400 w-10 text-right">{percentage}%</span>
                )}
            </div>
        </div>
    );
}

// Helper to get container name from container (supports both string and object format)
const getContainerName = (container: any) => {
    return typeof container === 'object' ? container.name : container;
};

export default function PodFileBrowser({
    namespace,
    pod,
    containers,
    tabId,
    tabContext,
    linkIntent,
    podUID,
    storage,
}: PodFilesProps) {
    const { currentContext } = useK8s();
    const { openModal, closeModal, activeTabId } = useUI();
    const desktop = !isInServerMode();
    const writeGrant = usePluginPermission('pod-files', 'pod.files.write');
    const canDownload = usePluginPermission('pod-files', 'pod.files.download') && desktop;
    const canUseHelper = usePluginPermission('pod-files', 'pod.files.helper');
    const containerNames: string[] = containers.map(getContainerName);
    // A tab that a Kubikles link opened waits for a Connect click before it lists files. A link
    // can name the container; it must be one of this pod's containers.
    const linkStart = (intent: LinkIntent | undefined) => {
        const linked = intent?.container && containerNames.includes(intent.container) ? intent.container : '';
        const container = linked || (containerNames.length === 1 ? containerNames[0] : '');
        return { container, state: !container ? 'selecting' : 'confirm' };
    };
    const openedBy = useLinkIntent(tabContext ? intentKey(tabContext, 'files', namespace, pod) : null, intent => {
        const next = linkStart(intent);
        if (next.state === 'selecting' || (next.container === selectedContainer && state === 'browsing')) return;
        setCurrentPath('/');
        setFallback(false);
        setSelectedContainer(next.container);
        setState(next.state);
    });
    // The opener passes the intent of the link that opened the tab (linkIntent); see takePendingIntent.
    const [start] = useState(() => linkStart(linkIntent ?? openedBy));
    // Show container selector initially if multiple containers available
    const [state, setState] = useState(start.state);
    const [currentPath, setCurrentPath] = useState('/');
    const [files, setFiles] = useState<app.PodFileInfo[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<any>(null);
    const [selectedContainer, setSelectedContainer] = useState(start.container);
    useTabLink({ container: selectedContainer || undefined });
    const [selectedFiles, setSelectedFiles] = useState(new Set<any>());
    const [progress, setProgress] = useState<any>(null);
    const [helper, setHelper] = useState('');
    const [isDragging, setIsDragging] = useState(false);
    const [showNewFolderInput, setShowNewFolderInput] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const dropZoneRef = useRef<HTMLDivElement>(null);
    const newFolderInputRef = useRef<any>(null);
    const dragCounterRef = useRef(0);
    const dragLeaveTimeoutRef = useRef<any>(null);

    const [fallback, setFallback] = useState(false);
    const [transfer, setTransfer] = useState<Transfer | null>(null);
    const [transferring, setTransferring] = useState(false);
    const [history, setHistory] = useState<string[]>([]);
    const [showHistory, setShowHistory] = useState(false);
    const [preview, setPreview] = useState<{ path: string; text: string } | null>(null);
    const isStale = !podUID || !tabContext || tabContext !== currentContext;
    const disk = storage[selectedContainer];
    const mount = mountAt(disk, currentPath);
    const readOnly = mount?.readOnly ?? disk?.rootReadOnly;
    const canWrite = writeGrant && !readOnly && !transferring;
    const canUpload = canWrite && desktop;
    const allowFallback = fallback && canUseHelper;
    const scope: app.PodFileScope = { context: tabContext, uid: podUID, namespace, pod, container: selectedContainer,
        mode: allowFallback && helper ? 'helper' : 'direct' };
    const canDrop = !loading && !error && !transfer && canUpload && !isStale && state === 'browsing' && !!selectedContainer && activeTabId === tabId;
    const uploadDirectory = currentPath === '/' ? '/' : currentPath + '/';

    const [revision, loadFiles] = React.useReducer((n: number) => n + 1, 0);
    const matchesTarget = useCallback((data: FileEventTarget) =>
        data.context === tabContext && data.namespace === namespace &&
        data.pod === pod && data.container === selectedContainer,
    [tabContext, namespace, pod, selectedContainer]);
    const helperWasAllowed = useRef(canUseHelper);
    useEffect(() => {
        // Revoking helper access can change which filesystem the same path
        // names. Refresh even if a previous listing is still in flight.
        if (!canUseHelper && helperWasAllowed.current) setFallback(false);
        helperWasAllowed.current = canUseHelper;
        if (isStale || state !== 'browsing' || !canUseHelper) return;
        return EventsOn('file:helper', (data: FileEventTarget & { helper: string }) => {
            if (fallback && matchesTarget(data)) setHelper(data.helper);
        });
    }, [canUseHelper, fallback, isStale, state, matchesTarget]);

    useEffect(() => {
        if (isStale || !namespace || !pod || !selectedContainer || state !== 'browsing') return;
        let cancelled = false;
        setHelper('');
        setLoading(true);
        setError(null);
        setSelectedFiles(new Set());
        const request: Promise<app.PodFileInfo[]> = ListPodFiles({
            context: tabContext, namespace, pod, uid: podUID, container: selectedContainer, mode: allowFallback ? 'fallback' : 'direct',
        }, currentPath);
        request.then(result => {
            if (!cancelled) setFiles(result || []);
        }).catch(err => {
            if (cancelled) return;
            setError(err?.message || String(err));
            setFiles([]);
        }).finally(() => {
            if (!cancelled) setLoading(false);
        });
        return () => { cancelled = true; };
    }, [tabContext, namespace, pod, podUID, selectedContainer, currentPath, state, isStale, revision, allowFallback]);

    useEffect(() => {
        if (canWrite && !isStale) return;
        setShowNewFolderInput(false);
        setNewFolderName('');
    }, [canWrite, isStale]);

    // Handle container selection and start browsing
    const handleContainerSelect = (container: any) => {
        setSelectedContainer(container);
        setCurrentPath('/');
        setFallback(false);
        setState('confirm');
    };

    useEffect(() => {
        setProgress(null);
        if (state !== 'browsing' || isStale) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cancel = EventsOn('file:progress', (data: any) => {
            if (!matchesTarget(data)) return;
            clearTimeout(timer);
            setProgress(data);
            if (data.done) {
                timer = setTimeout(() => {
                    setProgress(null);
                    if (data.operation === 'upload' && !data.error) loadFiles();
                }, 1000);
            }
        });
        return () => {
            clearTimeout(timer);
            cancel();
        };
    }, [state, isStale, matchesTarget]);

    // Wails supports one window-wide listener. Only the visible, connected
    // tab may register, and a drop must land inside its own file browser.
    useEffect(() => {
        setIsDragging(false);
        dragCounterRef.current = 0;
        if (!canDrop) return;
        OnFileDrop(async (x: number, y: number, paths: string[]) => {
            setIsDragging(false);
            dragCounterRef.current = 0;
            if (!dropZoneRef.current?.contains(document.elementFromPoint(x, y))) return;
            if (paths.length) setTransfer({ operation: 'upload', paths });
        }, false);
        return () => {
            OnFileDropOff();
        };
    }, [namespace, pod, selectedContainer, uploadDirectory, canDrop]);

    // Handle drag events for visual feedback only
    // These don't interfere with Wails native drop handling
    // Use debounced approach to prevent window glitching from rapid event firing
    const handleDragEnter = useCallback((e: any) => {
        e.preventDefault();
        e.stopPropagation();

        // Clear any pending hide timeout
        if (dragLeaveTimeoutRef.current) {
            clearTimeout(dragLeaveTimeoutRef.current);
            dragLeaveTimeoutRef.current = null;
        }

        dragCounterRef.current++;
        if (canDrop && !isDragging) {
            setIsDragging(true);
        }
    }, [canDrop, isDragging]);

    const handleDragOver = useCallback((e: any) => {
        e.preventDefault();
        e.stopPropagation();
        // Keep the drag indicator alive
        if (dragLeaveTimeoutRef.current) {
            clearTimeout(dragLeaveTimeoutRef.current);
            dragLeaveTimeoutRef.current = null;
        }
    }, []);

    const handleDragLeave = useCallback((e: any) => {
        e.preventDefault();
        e.stopPropagation();
        dragCounterRef.current--;

        // Debounce the drag leave - wait a bit before hiding
        // This prevents flickering when crossing element boundaries
        if (dragCounterRef.current <= 0) {
            dragCounterRef.current = 0;
            if (dragLeaveTimeoutRef.current) {
                clearTimeout(dragLeaveTimeoutRef.current);
            }
            dragLeaveTimeoutRef.current = setTimeout(() => {
                setIsDragging(false);
                dragLeaveTimeoutRef.current = null;
            }, 50);
        }
    }, []);

    const handleDrop = useCallback((e: any) => {
        e.preventDefault();
        e.stopPropagation();

        if (dragLeaveTimeoutRef.current) {
            clearTimeout(dragLeaveTimeoutRef.current);
            dragLeaveTimeoutRef.current = null;
        }

        dragCounterRef.current = 0;
        setIsDragging(false);
        // Wails OnFileDrop handles the actual file processing
    }, []);

    // Cleanup timeout on unmount
    useEffect(() => {
        return () => {
            if (dragLeaveTimeoutRef.current) {
                clearTimeout(dragLeaveTimeoutRef.current);
            }
        };
    }, []);

    // Navigation
    const navigateTo = (path: any) => {
        setCurrentPath(path);
    };

    const navigateUp = () => {
        if (currentPath === '/') return;
        const parts = currentPath.split('/').filter(Boolean);
        parts.pop();
        setCurrentPath('/' + parts.join('/'));
    };

    const handleFileDoubleClick = (file: any) => {
        if (file.isDir) {
            if (file.name === '..') {
                navigateUp();
            } else {
                const newPath = currentPath === '/'
                    ? '/' + file.name
                    : currentPath + '/' + file.name;
                navigateTo(newPath);
            }
        }
    };

    const toggleFileSelection = (file: any, e?: any) => {
        if (e) e.stopPropagation();
        if (file.name === '..') return;
        setSelectedFiles(prev => {
            const next = new Set(prev);
            if (next.has(file.name)) {
                next.delete(file.name);
            } else {
                next.add(file.name);
            }
            return next;
        });
    };

    const selectableFiles = files.filter((f: any) => f.name !== '..');

    const toggleSelectAll = () => {
        if (selectedFiles.size === selectableFiles.length) {
            setSelectedFiles(new Set<any>());
        } else {
            setSelectedFiles(new Set(selectableFiles.map((f: any) => f.name)));
        }
    };

    // Get selected file objects
    const getSelectedFileObjects = () => {
        return files.filter((f: any) => selectedFiles.has(f.name));
    };

    const picked = getSelectedFileObjects();
    const single = picked.length === 1 ? picked[0] : null;
    const singlePath = uploadDirectory + single?.name;
    const canDelete = canWrite && picked.every(f => canChangePath(disk, uploadDirectory + f.name));
    const transferID = useRef(0);
    useEffect(() => {
        setTransfer(null);
        setPreview(null);
        if (isStale) setState('confirm');
        return () => { transferID.current++; };
    }, [isStale, state, podUID, selectedContainer, currentPath, canDownload, writeGrant, allowFallback, helper]);
    useEffect(() => { setPreview(null); }, [singlePath, revision]);

    const handleDownload = () => {
        if (!canDownload || isStale || !picked.length) return;
        setTransfer({ operation: 'download', entries: picked });
    };
    const handleUpload = async () => {
        if (!canUpload || isStale) return;
        const id = transferID.current;
        try {
            const local = await ChoosePodUpload();
            if (id === transferID.current && local) setTransfer({ operation: 'upload', paths: [local] });
        } catch (reason) { if (id === transferID.current) setError(String(reason)); }
    };

    async function startTransfer(uploads: ReviewedUpload[]) {
        if (!transfer || isStale || transferring) return;
        const id = transferID.current;
        const record = (result: string) => setHistory(prev => [
            [new Date().toISOString().slice(11, 19) + ' UTC', selectedContainer, transfer.operation, result].join(' · '),
            ...prev.slice(0, 49),
        ]);
        setTransfer(null);
        setTransferring(true);
        try {
            if (transfer.operation === 'upload' && canUpload) {
                for (const item of uploads) {
                    if (transferID.current !== id) break;
                    try {
                        await UploadFileToPod(scope, item.local, uploadDirectory, item.conflict);
                        record(uploadDirectory + item.name + ' · Complete');
                    } catch (error) {
                        record(uploadDirectory + item.name + ' · ' + diagnosticText(String(error)));
                        setShowHistory(true);
                    }
                }
                if (transferID.current === id) loadFiles();
            } else if (transfer.operation === 'download' && canDownload) {
                const selected = transfer.entries;
                const names = selected.map(entry => entry.name);
                try {
                    if (selected.length > 1) await DownloadPodFiles(scope, currentPath, names);
                    else if (selected[0].isDir) await DownloadPodFolder(scope, uploadDirectory + selected[0].name);
                    else await DownloadPodFile(scope, uploadDirectory + selected[0].name);
                    record(uploadDirectory + names.join(', ') + ' · Complete');
                } catch (error) {
                    record(uploadDirectory + names.join(', ') + ' · ' + diagnosticText(String(error)));
                    setShowHistory(true);
                }
            }
        } finally { setTransferring(false); }
    }

    async function readPreview() {
        const id = transferID.current;
        setPreview({ path: singlePath, text: 'Reading…' });
        try {
            const text = await PreviewPodText(scope, singlePath);
            if (id === transferID.current) setPreview({ path: singlePath, text: diagnosticText(text) || 'Empty file' });
        } catch (err) {
            if (id === transferID.current) setPreview({ path: singlePath, text: diagnosticText(String(err)) });
        }
    }

    const handleCreateFolder = async () => {
        if (!canWrite || isStale || !newFolderName.trim()) return;
        if (/[/]/.test(newFolderName) || ['.', '..'].includes(newFolderName.trim())) {
            setError('Use a single folder name.');
            return;
        }

        const dirPath = currentPath === '/'
            ? '/' + newFolderName.trim()
            : currentPath + '/' + newFolderName.trim();

        try {
            await CreatePodDirectory(scope, dirPath);
            setNewFolderName('');
            setShowNewFolderInput(false);
            loadFiles();
        } catch (err: any) {
            setError('Failed to create directory: ' + (err.message || String(err)));
        }
    };

    // Each deletion is a separate bridge call. A confirmation must never
    // resume on a different target or after the plugin loses access.
    const deleteGeneration = useRef(0);
    useEffect(() => () => {
        deleteGeneration.current++;
    }, [isStale, state, namespace, pod, selectedContainer, currentPath, canWrite, canUseHelper]);

    const handleDelete = () => {
        if (!canDelete || isStale) return;
        const selected = getSelectedFileObjects();
        if (selected.length === 0) return;
        const generation = deleteGeneration.current;

        const message = selected.length === 1
            ? `Delete "${selected[0].name}"? This cannot be undone.`
            : `Delete ${selected.length} items? This cannot be undone.`;

        openModal({
            pluginId: 'pod-files',
            title: 'Confirm Delete',
            content: message + ' ' + [tabContext, namespace, pod, selectedContainer, uploadDirectory].join(' / '),
            confirmText: 'Delete',
            confirmStyle: 'danger',
            onConfirm: async () => {
                closeModal();
                if (generation !== deleteGeneration.current) return;
                setLoading(true);
                try {
                    for (const file of selected) {
                        if (generation !== deleteGeneration.current) break;
                        const filePath = currentPath === '/'
                            ? '/' + file.name
                            : currentPath + '/' + file.name;
                        await DeletePodFile(scope, filePath);
                    }
                    setSelectedFiles(new Set<any>());
                    loadFiles();
                } catch (err: any) {
                    console.error('Failed to delete:', err);
                    setError('Failed to delete: ' + (err.message || String(err)));
                } finally {
                    setLoading(false);
                }
            }
        });
    };

    // Focus new folder input when shown
    useEffect(() => {
        if (showNewFolderInput && newFolderInputRef.current) {
            newFolderInputRef.current.focus();
        }
    }, [showNewFolderInput]);

    // Build breadcrumb
    const pathParts = currentPath.split('/').filter(Boolean);

    return (
        <div
            className="pod-files flex flex-col h-full bg-background relative"
            role="region"
            aria-label={`Files in ${namespace}/${pod}`}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            ref={dropZoneRef}
        >
            {/* Container Selection View */}
            {state === 'confirm' && (
                <LinkConfirm
                    action="files"
                    helperAllowed={allowFallback}
                    linked={!!(linkIntent?.confirm || openedBy?.confirm)}
                    disabled={isStale} uid={podUID}
                    namespace={namespace}
                    pod={pod}
                    container={selectedContainer}
                    context={tabContext}
                    onConfirm={() => setState('browsing')}
                    onChooseContainer={containerNames.length > 1 ? () => setState('selecting') : undefined}
                >
                    <p className="inspection-message">Pod exec · {writeGrant ? 'Changes allowed on writable paths' : 'Read only'}{!desktop && ' · Native transfers require desktop'}</p>
                    {canUseHelper && <label className="inspection-line"><input type="checkbox" checked={fallback}
                        onChange={e => setFallback(e.target.checked)}/> Allow helper if file tools are missing</label>}
                    {isStale && <p className="inspection-message warning">Return to the original cluster and review this pod to reconnect.</p>}
                </LinkConfirm>
            )}

            {state === 'selecting' && (
                <ContainerSelector
                    containers={containers}
                    podName={pod}
                    title="Select Container"
                    description={<>Choose a container to browse files in <span className="font-medium text-foreground">{pod}</span></>}
                    onSelect={handleContainerSelect}
                />
            )}

            {/* Stale Tab Banner */}
            {state === 'browsing' && isStale && (
                <div className="flex items-center gap-2 px-4 py-2 bg-red-900/30 border-b border-red-500/50 text-red-400 shrink-0">
                    <ExclamationTriangleIcon className="h-5 w-5" />
                    <span className="text-sm">
                        Read-only: This file browser is from context <span className="font-medium">{tabContext}</span>.
                    </span>
                </div>
            )}

            {state === 'browsing' && !isStale && canUseHelper && helper && (
                <div role="status" className="px-4 py-2 text-xs text-amber-300 bg-amber-500/10 border-b border-amber-500/30">
                    Browsing <strong>{helper}</strong>. Only mounted volumes are shared with {selectedContainer}.
                    Other paths belong to the helper.
                </div>
            )}

            {state === 'browsing' && <div className="session-target">
                <span>{tabContext} / {namespace} / {pod} / <strong>{selectedContainer}</strong> · {helper || 'Pod exec'}</span>
                <span>{mount ? mount.name + ' · ' + mount.source : helper ? 'Helper root' : 'Container root'}</span>
                {readOnly && <span className="inspection-warning">Read only</span>}
                {!!disk?.mounts.length && <select aria-label="Jump to mount" className="workspace-control" disabled={transferring} value=""
                    onChange={e => navigateTo(e.target.value)}>
                    <option value="" disabled>Mounts</option>
                    {disk.mounts.map(m => <option key={m.path} value={m.path}>{m.path} · {m.source}{m.readOnly ? ' · Read only' : ''}</option>)}
                </select>}
                <button className="workspace-control" disabled={transferring} onClick={() => setState('confirm')}>Access</button>
                {desktop ? <button className="workspace-control" aria-pressed={showHistory} onClick={() => setShowHistory(!showHistory)}>
                    Transfers ({history.length})
                </button> : <span>Transfers require desktop</span>}
            </div>}
            {showHistory && state === 'browsing' && <div className="file-history">
                {!history.length && <p>No transfers in this tab.</p>}
                {history.map((line, i) => <p key={i}>{line}</p>)}
            </div>}
            {transfer && <PodFileTransferReview request={transfer} directory={uploadDirectory} storage={disk} files={files}
                scope={scope} onCancel={() => setTransfer(null)} onAccept={startTransfer}/>}
            {/* Header - only show when browsing */}
            {state === 'browsing' && (
            <div className="flex flex-wrap gap-2 items-center justify-between px-3 py-1 border-b border-border bg-surface shrink-0">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                    {/* Container selector */}
                    {containers.length > 1 && (
                        <div className="flex items-center gap-2">
                            <span className="text-xs text-gray-500">Container:</span>
                            <div className="w-40">
                                <SearchSelect
                                    options={containers}
                                    value={selectedContainer}
                                    onChange={handleContainerSelect}
                                    placeholder="Select..."
                                    className="text-xs"
                                    getOptionValue={(c: any) => typeof c === 'object' ? c.name : c}
                                    getOptionLabel={(c: any) => typeof c === 'object' ? c.name : c}
                                />
                            </div>
                        </div>
                    )}

                    {/* Breadcrumb */}
                    <div className="flex flex-wrap items-center gap-1 text-sm">
                        <button
                            aria-label="Filesystem root" onClick={() => navigateTo('/')}
                            className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded"
                        >
                            <HomeIcon className="h-4 w-4" />
                        </button>
                        {pathParts.map((part: any, idx: number) => (
                            <React.Fragment key={idx}>
                                <ChevronRightIcon className="h-3 w-3 text-gray-600" />
                                <button
                                    onClick={() => navigateTo('/' + pathParts.slice(0, idx + 1).join('/'))}
                                    className="px-1 text-gray-400 hover:text-white hover:bg-white/10 rounded truncate max-w-[120px]"
                                    title={part}
                                >
                                    {part}
                                </button>
                            </React.Fragment>
                        ))}
                    </div>

                    {/* Selection count */}
                    {selectedFiles.size > 0 && (
                        <div className="flex items-center gap-2 text-xs text-gray-400">
                            <span className="px-2 py-0.5 bg-primary/20 text-primary rounded">
                                {selectedFiles.size} selected
                            </span>
                            <button
                                onClick={() => setSelectedFiles(new Set<any>())}
                                className="text-gray-500 hover:text-white"
                            >
                                Clear
                            </button>
                        </div>
                    )}
                </div>

                {/* Actions */}
                <div className="flex items-center gap-1">
                    {!writeGrant && (
                        <Tooltip content={canUseHelper
                            ? 'Browsing can still add a helper container. Change access in Settings → Plugins → Pod Files.'
                            : 'Change access in Settings → Plugins → Pod Files'}>
                            <span className="px-1 text-xs text-gray-400 whitespace-nowrap">
                                {canUseHelper ? 'File changes off' : 'Read only'}
                            </span>
                        </Tooltip>
                    )}
                    <Tooltip content="Refresh">
                        <button
                            aria-label="Refresh files"
                            onClick={loadFiles}
                            disabled={loading || isStale}
                            className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-50"
                        >
                            <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                        </button>
                    </Tooltip>
                    {(canWrite || canDownload) && <div className="w-px h-4 bg-border mx-1" />}
                    {canUpload && (
                        <Tooltip content="Upload file">
                            <button
                                aria-label="Upload file"
                                onClick={handleUpload}
                                disabled={isStale || !!progress || loading || !!error}
                                className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-50"
                            >
                                <ArrowUpTrayIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                    )}
                    {canWrite && (
                        <Tooltip content="New folder">
                            <button
                                aria-label="New folder"
                                onClick={() => setShowNewFolderInput(true)}
                                disabled={isStale}
                                className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-50"
                            >
                                <FolderPlusIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                    )}
                    {canDownload && (
                        <Tooltip content={selectedFiles.size > 0 ? `Download ${selectedFiles.size} item${selectedFiles.size > 1 ? 's' : ''}` : "Download"}>
                            <button
                                aria-label="Download"
                                onClick={handleDownload}
                                disabled={loading || selectedFiles.size === 0 || isStale || !!progress || transferring}
                                className="p-1.5 rounded text-gray-400 hover:text-white hover:bg-white/10 disabled:opacity-50"
                            >
                                <ArrowDownTrayIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                    )}
                    {canWrite && (
                        <Tooltip content={selectedFiles.size > 0 ? `Delete ${selectedFiles.size} item${selectedFiles.size > 1 ? 's' : ''}` : "Delete"}>
                            <button
                                aria-label="Delete"
                                onClick={handleDelete}
                                disabled={loading || selectedFiles.size === 0 || isStale || !canDelete}
                                className="p-1.5 rounded text-gray-400 hover:text-red-400 hover:bg-red-500/10 disabled:opacity-50"
                            >
                                <TrashIcon className="h-4 w-4" />
                            </button>
                        </Tooltip>
                    )}
                </div>
            </div>
            )}

            {/* New folder input */}
            {canWrite && !isStale && state === 'browsing' && showNewFolderInput && (
                <div className="flex items-center gap-2 px-4 py-2 border-b border-border bg-surface/50">
                    <FolderPlusIcon className="h-4 w-4 text-gray-500" />
                    <input
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        ref={newFolderInputRef}
                        type="text"
                        placeholder="New folder name..."
                        value={newFolderName}
                        onChange={(e: any) => setNewFolderName(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') handleCreateFolder();
                            if (e.key === 'Escape') {
                                setShowNewFolderInput(false);
                                setNewFolderName('');
                            }
                        }}
                        className="flex-1 bg-background border border-border rounded px-2 py-1 text-sm text-white focus:outline-none focus:border-primary"
                    />
                    <button
                        onClick={handleCreateFolder}
                        disabled={!newFolderName.trim()}
                        className="px-3 py-1 text-sm bg-primary text-white rounded hover:bg-primary/80 disabled:opacity-50"
                    >
                        Create
                    </button>
                    <button
                        onClick={() => {
                            setShowNewFolderInput(false);
                            setNewFolderName('');
                        }}
                        className="px-3 py-1 text-sm text-gray-400 hover:text-white"
                    >
                        Cancel
                    </button>
                </div>
            )}

            {/* File list */}
            {state === 'browsing' && (
            <div className="flex-1 overflow-auto">
                {loading ? (
                    <div className="flex items-center justify-center h-full">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
                    </div>
                ) : error ? (
                    <div className="flex flex-col items-center justify-center h-full text-red-400">
                        <ExclamationTriangleIcon className="h-8 w-8 mb-2" />
                        <span className="text-sm">{error}</span>
                        {!canUseHelper && (
                            <span className="mt-2 text-xs text-gray-400">
                                This container must provide its own file tools. Helper containers are off in Settings → Plugins → Pod Files.
                            </span>
                        )}
                        <button
                            onClick={loadFiles}
                            className="mt-3 px-4 py-2 text-sm bg-primary/20 text-primary rounded hover:bg-primary/30"
                        >
                            Retry
                        </button>
                    </div>
                ) : files.length === 0 ? (
                    <div className="flex items-center justify-center h-full text-gray-500">
                        <span>Empty directory</span>
                    </div>
                ) : (
                    <table className="w-full text-sm">
                        <thead className="sticky top-0 bg-surface border-b border-border">
                            <tr className="text-left text-xs text-gray-500">
                                <th className="pl-4 pr-2 py-2 w-8">
                                    <input
                                        type="checkbox"
                                        aria-label="Select all files" checked={selectableFiles.length > 0 && selectedFiles.size === selectableFiles.length}
                                        onChange={toggleSelectAll}
                                        className="w-3.5 h-3.5 rounded border-gray-500 bg-transparent text-primary focus:ring-primary focus:ring-offset-0 cursor-pointer"
                                    />
                                </th>
                                <th className="px-2 py-2 font-medium">Name</th>
                                <th className="px-4 py-2 font-medium w-24 text-right">Size</th>
                                <th className="px-4 py-2 font-medium w-28">Permissions</th>
                                <th className="px-4 py-2 font-medium w-20">Owner</th>
                                <th className="px-4 py-2 font-medium w-36">Modified</th>
                            </tr>
                        </thead>
                        <tbody>
                            {files.map((file: any, idx: number) => (
                                <tr
                                    key={idx} tabIndex={0}
                                    onKeyDown={e => { if (e.target === e.currentTarget && e.key === 'Enter') file.isDir ? handleFileDoubleClick(file) : toggleFileSelection(file); }}
                                    onClick={() => toggleFileSelection(file)}
                                    onDoubleClick={() => handleFileDoubleClick(file)}
                                    className={`cursor-pointer transition-colors ${
                                        selectedFiles.has(file.name)
                                            ? 'bg-primary/20'
                                            : 'hover:bg-white/5'
                                    }`}
                                >
                                    <td className="pl-4 pr-2 py-2">
                                        {file.name !== '..' ? (
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${file.name}`} checked={selectedFiles.has(file.name)}
                                                onChange={(e: any) => toggleFileSelection(file, e)}
                                                onClick={(e) => e.stopPropagation()}
                                                className="w-3.5 h-3.5 rounded border-gray-500 bg-transparent text-primary focus:ring-primary focus:ring-offset-0 cursor-pointer"
                                            />
                                        ) : (
                                            <span className="inline-block w-3.5 h-3.5" />
                                        )}
                                    </td>
                                    <td className="px-2 py-2">
                                        <div className="flex items-center gap-2">
                                            {file.isDir ? (
                                                <FolderIcon className="h-4 w-4 text-amber-400 shrink-0" />
                                            ) : (
                                                <DocumentIcon className="h-4 w-4 text-gray-400 shrink-0" />
                                            )}
                                            <span className={`truncate ${file.isDir ? 'text-white' : 'text-gray-300'}`}>
                                                {file.name}
                                            </span>
                                            {mountAt(disk, uploadDirectory + file.name)?.readOnly && <span className="inspection-warning">Read only</span>}
                                        </div>
                                    </td>
                                    <td className="px-4 py-2 text-right text-gray-400 font-mono text-xs">
                                        {file.isDir ? '-' : formatBytes(file.size)}
                                    </td>
                                    <td className="px-4 py-2 text-gray-500 font-mono text-xs">
                                        {file.permissions}
                                    </td>
                                    <td className="px-4 py-2 text-gray-500 text-xs">
                                        {file.owner}
                                    </td>
                                    <td className="px-4 py-2 text-gray-500 text-xs">
                                        {file.modTime}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
            )}

            {state === 'browsing' && single && <div className="file-preview">
                <div className="inspection-line">
                    <code className="break-all">{singlePath}</code>
                    <span>{single.owner}:{single.group} · {single.permissions} · {single.modTime}</span>
                    {!single.isDir && canDownload && !mountAt(disk,singlePath)?.sensitive && !isStale &&
                        <button className="workspace-control" onClick={readPreview}>Preview text · 8 KiB</button>}
                    {single.isDir && <button className="workspace-control" onClick={() => handleFileDoubleClick(single)}>Open folder</button>}
                </div>
                {preview?.path === singlePath && canDownload && !isStale && <pre>{preview.text}</pre>}
            </div>}
            {canDrop && (
            <div
                className={`absolute inset-0 bg-primary/10 border-2 border-dashed border-primary rounded-lg flex items-center justify-center z-10 pointer-events-none transition-opacity duration-150 ${
                    isDragging ? 'opacity-100' : 'opacity-0 invisible'
                }`}
            >
                <div className="text-center">
                    <ArrowUpTrayIcon className="h-12 w-12 text-primary mx-auto mb-2" />
                    <span className="text-primary font-medium">Drop files to upload to {currentPath}</span>
                </div>
            </div>
            )}

            {/* Progress bar */}
            {state === 'browsing' && <ProgressBar progress={progress} />}
        </div>
    );
}
