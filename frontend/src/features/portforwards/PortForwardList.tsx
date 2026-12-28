import React, { useMemo, useState, useCallback, useRef, useEffect } from 'react';
import {
    PlayIcon,
    StopIcon,
    TrashIcon,
    StarIcon,
    ArrowTopRightOnSquareIcon,
    PlusIcon,
    EllipsisVerticalIcon,
    PencilSquareIcon,
    MagnifyingGlassIcon,
    PowerIcon,
    LockClosedIcon
} from '@heroicons/react/24/outline';
import { StarIcon as StarIconSolid, PowerIcon as PowerIconSolid, LockClosedIcon as LockClosedIconSolid } from '@heroicons/react/24/solid';
import { usePortForwards } from '~/hooks/usePortForwards';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { forwardURL, localEndpoint, hasListener } from '~/utils/forwardAddress';
import { requestOpenLocal } from '~/lib/links/bus';
import PortForwardDialog from './PortForwardDialog';
import { BrowserOpenURL } from 'wailsjs/runtime/runtime';

const StatusText = ({ status }: any) => {
    const colors: Record<string, string> = {
        running: 'text-green-400',
        reconnecting: 'text-yellow-400',
        starting: 'text-yellow-400',
        stopped: 'text-gray-400',
        error: 'text-red-400'
    };

    return (
        <span className={`text-sm font-medium capitalize ${colors[status] || colors.stopped}`}>
            {status || 'stopped'}
        </span>
    );
};

// Column definitions
const ALL_COLUMNS = [
    { key: 'favorite', label: '', alwaysVisible: true },
    { key: 'autoStart', label: '', alwaysVisible: true },
    { key: 'keepAlive', label: '', alwaysVisible: true },
    { key: 'label', label: 'Label' },
    { key: 'context', label: 'Context', contextOnly: false },
    { key: 'namespace', label: 'Namespace' },
    { key: 'type', label: 'Type' },
    { key: 'resource', label: 'Resource' },
    { key: 'localPort', label: 'Local listener' },
    { key: 'remotePort', label: 'Remote Port' },
    { key: 'status', label: 'Status' },
    { key: 'actions', label: '', alwaysVisible: true, isActions: true }
];

export default function PortForwardList({ isVisible }: { isVisible: boolean }) {
    const { currentContext, contexts } = useK8s();
    const { openModal, closeModal } = useUI();
    const [failures, setFailures] = useState<Record<string, string>>({});
    const [pending, setPending] = useState('');
    const [showAllContexts, setShowAllContexts] = useState(false);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [editingConfig, setEditingConfig] = useState<any>(null);
    const [hiddenColumns, setHiddenColumns] = useState(new Set(['type']));
    const [showColumnMenu, setShowColumnMenu] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const columnMenuRef = useRef<any>(null);
    const searchInputRef = useRef<any>(null);

    // Filter by current context unless showing all
    const contextFilter = showAllContexts ? '' : currentContext;

    // Handle click outside column menu
    useEffect(() => {
        const handleClickOutside = (event: any) => {
            if (columnMenuRef.current && !columnMenuRef.current.contains(event.target)) {
                setShowColumnMenu(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Get visible columns based on settings
    const visibleColumns = useMemo(() => {
        return ALL_COLUMNS.filter((col: any) => {
            if (col.alwaysVisible) return true;
            if (col.contextOnly && !showAllContexts) return false;
            return !hiddenColumns.has(col.key);
        });
    }, [hiddenColumns, showAllContexts]);

    const toggleColumn = useCallback((key: any) => {
        setHiddenColumns(prev => {
            const next = new Set(prev);
            if (next.has(key)) {
                next.delete(key);
            } else {
                next.add(key);
            }
            return next;
        });
    }, []);

    const {
        configs,
        loading,
        error,
        refresh,
        updateConfig,
        deleteConfig,
        startForward,
        stopForward,
        getStatus,
        getError
    } = usePortForwards(contextFilter, isVisible);

    const isActive = useCallback((id: string) => hasListener(getStatus(id)), [getStatus]);
    const handleAdd = useCallback(() => {
        setEditingConfig(null);
        setDialogOpen(true);
    }, []);

    const handleViewResource = useCallback((config: any) => {
        const service = config.resourceType === 'service';
        requestOpenLocal({
            target: 'view', cluster: { context: config.context }, view: service ? 'services' : 'pods',
            namespaces: [config.namespace],
            resource: { kind: service ? 'Service' : 'Pod', name: config.resourceName, namespace: config.namespace },
        });
    }, []);

    const handleEditConfig = useCallback((config: any) => {
        setEditingConfig(config);
        setDialogOpen(true);
    }, []);

    const handleDelete = useCallback((config: any) => {
        openModal({
            title: 'Delete Port Forward',
            content: `Are you sure you want to delete the port forward "${config.label || config.resourceName}"?`,
            confirmText: 'Delete',
            confirmStyle: 'danger',
            onConfirm: async () => {
                try {
                    // Stop the forward first if it's running
                    if (isActive(config.id)) {
                        await stopForward(config.id);
                    }
                    await deleteConfig(config.id);
                    closeModal();
                } catch (err: any) {
                    console.error('Failed to delete:', err);
                }
            }
        });
    }, [deleteConfig, stopForward, isActive, openModal, closeModal]);

    const handleToggle = useCallback(async (config: any) => {
        const stopping = isActive(config.id);
        setPending(config.id);
        setFailures(prev => ({ ...prev, [config.id]: '' }));
        try {
            if (stopping) await stopForward(config.id);
            else await startForward(config.id);
        } catch (err) {
            setFailures(prev => ({ ...prev, [config.id]: String(err) }));
            if (!stopping) handleEditConfig(config);
        } finally {
            setPending('');
            await refresh();
        }
    }, [isActive, startForward, stopForward, handleEditConfig, refresh]);

    const handleToggleFavorite = useCallback(async (config: any) => {
        try {
            await updateConfig({ ...config, favorite: !config.favorite });
        } catch (err: any) {
            console.error('Failed to toggle favorite:', err);
        }
    }, [updateConfig]);

    const handleToggleAutoStart = useCallback(async (config: any) => {
        try {
            const newAutoStart = !config.autoStart;
            await updateConfig({ ...config, autoStart: newAutoStart });
            // If both flags are now on and forward isn't active, start it
            if (newAutoStart && config.keepAlive && !isActive(config.id)) {
                await startForward(config.id);
            }
        } catch (err: any) {
            console.error('Failed to toggle autoStart:', err);
        }
    }, [updateConfig, isActive, startForward]);

    const handleToggleKeepAlive = useCallback(async (config: any) => {
        try {
            const newKeepAlive = !config.keepAlive;
            await updateConfig({ ...config, keepAlive: newKeepAlive });
            // If both flags are now on and forward isn't active, start it
            if (newKeepAlive && config.autoStart && !isActive(config.id)) {
                await startForward(config.id);
            }
        } catch (err: any) {
            console.error('Failed to toggle keepAlive:', err);
        }
    }, [updateConfig, isActive, startForward]);

    const handleOpenBrowser = useCallback((config: any) => {
        BrowserOpenURL(forwardURL(config));
    }, []);

    // Filter and sort configs: search filter, then favorites first, then by name
    const filteredAndSortedConfigs = useMemo(() => {
        let result = [...configs];

        // Apply search filter
        if (searchTerm.trim()) {
            const term = searchTerm.toLowerCase();
            result = result.filter((config: any) => {
                const label = (config.label || '').toLowerCase();
                const resource = (config.resourceName || '').toLowerCase();
                const namespace = (config.namespace || '').toLowerCase();
                const context = (config.context || '').toLowerCase();
                const localPort = String(config.localPort || '');
                const remotePort = String(config.remotePort || '');
                const type = (config.resourceType || '').toLowerCase();

                return label.includes(term) ||
                       resource.includes(term) ||
                       namespace.includes(term) ||
                       context.includes(term) ||
                       localPort.includes(term) ||
                       remotePort.includes(term) ||
                       type.includes(term) || localEndpoint(config).includes(term) ||
                       (failures[config.id] ? 'error' : getStatus(config.id)).includes(term);
            });
        }

        // Sort: favorites first, then by label/name
        return result.sort((a, b) => {
            if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
            const nameA = a.label || a.resourceName;
            const nameB = b.label || b.resourceName;
            return nameA.localeCompare(nameB);
        });
    }, [configs, searchTerm, failures, getStatus]);

    return (
        <div className="forward-list h-full flex flex-col">
            {/* Header */}
            <div className="border-b border-border flex flex-wrap items-center justify-between p-4 bg-surface shrink-0 gap-3">
                <div className="flex flex-wrap items-center gap-3 flex-1">
                    <h1 className="text-lg font-semibold text-text shrink-0">Port Forwards</h1>

                    {/* Search Bar */}
                    <div className="relative max-w-md w-full">
                        <MagnifyingGlassIcon className="pointer-events-none h-4 w-4 text-gray-400 absolute left-3 top-1/2 transform -translate-y-1/2" />
                        <input
                            autoCapitalize="off"
                            ref={searchInputRef}
                            type="text"
                            value={searchTerm}
                            onChange={(e: any) => setSearchTerm(e.target.value)}
                            placeholder="Search port forwards..."
                            className="w-full bg-background border border-border rounded-md pl-9 pr-4 py-1.5 text-sm text-text focus:outline-none focus:border-primary transition-colors"
                            autoComplete="off"
                            autoCorrect="off"
                            spellCheck="false"
                        />
                    </div>

                    <span className="text-sm text-gray-400 shrink-0">
                        {searchTerm ? `${filteredAndSortedConfigs.length} of ${configs.length}` : configs.length} {configs.length === 1 ? 'forward' : 'forwards'}
                    </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-sm text-gray-400 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={showAllContexts}
                            onChange={(e: any) => setShowAllContexts(e.target.checked)}
                            className="w-4 h-4 rounded border-gray-600 bg-gray-800 text-primary focus:ring-primary"
                        />
                        Show all contexts
                    </label>
                    <button
                        onClick={handleAdd}
                        className="flex items-center gap-2 px-3 py-1.5 text-sm bg-primary hover:bg-primary/80 text-white rounded transition-colors"
                    >
                        <PlusIcon className="w-4 h-4" />
                        Add Port Forward
                    </button>
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 overflow-auto">
                {loading ? (
                    <div className="flex items-center justify-center h-32">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                    </div>
                ) : error ? (
                    <div className="flex items-center justify-center h-32 text-red-400">
                        Failed to load port forwards
                    </div>
                ) : configs.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-64 text-gray-400">
                        <p className="text-lg mb-2">No port forwards configured</p>
                        <p className="text-sm mb-4">Create a port forward to access services running in your cluster</p>
                        <button
                            onClick={handleAdd}
                            className="flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary/80 text-white rounded transition-colors"
                        >
                            <PlusIcon className="w-4 h-4" />
                            Add Port Forward
                        </button>
                    </div>
                ) : filteredAndSortedConfigs.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-64 text-gray-400">
                        <p className="text-lg mb-2">No matching port forwards</p>
                        <p className="text-sm">Try adjusting your search term</p>
                    </div>
                ) : (
                    <table className="w-full">
                        <thead className="bg-surface-light sticky top-0">
                            <tr className="text-left text-xs font-semibold text-gray-400 uppercase tracking-wider">
                                {visibleColumns.map((col) => (
                                    <th
                                        key={col.key}
                                        className={`px-6 py-3 ${col.key === 'favorite' ? 'w-8' : ''} ${col.isActions ? 'text-right' : ''}`}
                                    >
                                        {col.isActions ? (
                                            <div className="relative flex justify-end" ref={columnMenuRef}>
                                                <button
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setShowColumnMenu(!showColumnMenu);
                                                    }}
                                                    className="p-1 hover:bg-white/10 rounded transition-colors"
                                                    title="Configure columns"
                                                >
                                                    <EllipsisVerticalIcon className="h-5 w-5" />
                                                </button>
                                                {showColumnMenu && (
                                                    <div className="absolute right-0 top-full mt-1 w-48 bg-surface border border-border rounded-md shadow-lg z-50 py-1">
                                                        {ALL_COLUMNS.filter((c: any) => !c.alwaysVisible && (!c.contextOnly || showAllContexts)).map((c: any) => (
                                                            <label
                                                                key={c.key}
                                                                className="flex items-center px-4 py-2 text-sm text-text hover:bg-white/5 cursor-pointer"
                                                                onClick={(e) => e.stopPropagation()}
                                                            >
                                                                <input
                                                                    type="checkbox"
                                                                    checked={!hiddenColumns.has(c.key)}
                                                                    onChange={() => toggleColumn(c.key)}
                                                                    className="mr-2 rounded border-gray-600 bg-background text-primary focus:ring-primary"
                                                                />
                                                                {c.label}
                                                            </label>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ) : (
                                            col.label
                                        )}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {filteredAndSortedConfigs.map((config) => {
                                const live = getStatus(config.id);
                                const status = failures[config.id] && !hasListener(live) ? 'error' : live;
                                const active = hasListener(live);
                                const configError = failures[config.id] || getError(config.id);
                                const running = status === 'running';

                                return (
                                    <tr key={config.id} className="hover:bg-white/5 transition-colors">
                                        {visibleColumns.map((col) => {
                                            switch (col.key) {
                                                case 'favorite':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3">
                                                            <button
                                                                onClick={() => handleToggleFavorite(config)}
                                                                className="text-gray-400 hover:text-yellow-400 transition-colors"
                                                                title={config.favorite ? 'Remove from favorites' : 'Add to favorites'}
                                                            >
                                                                {config.favorite ? (
                                                                    <StarIconSolid className="w-4 h-4 text-yellow-400" />
                                                                ) : (
                                                                    <StarIcon className="w-4 h-4" />
                                                                )}
                                                            </button>
                                                        </td>
                                                    );
                                                case 'autoStart':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3">
                                                            <button
                                                                onClick={() => handleToggleAutoStart(config)}
                                                                className="text-gray-400 hover:text-blue-400 transition-colors"
                                                                title={config.autoStart ? 'Disable auto-start' : 'Auto-start when switching to this context'}
                                                            >
                                                                {config.autoStart ? (
                                                                    <PowerIconSolid className="w-4 h-4 text-blue-400" />
                                                                ) : (
                                                                    <PowerIcon className="w-4 h-4" />
                                                                )}
                                                            </button>
                                                        </td>
                                                    );
                                                case 'keepAlive':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3">
                                                            <button
                                                                onClick={() => handleToggleKeepAlive(config)}
                                                                className="text-gray-400 hover:text-purple-400 transition-colors"
                                                                title={config.keepAlive ? 'Disable keep alive' : 'Enable keep alive across contexts'}
                                                            >
                                                                {config.keepAlive ? (
                                                                    <LockClosedIconSolid className="w-4 h-4 text-purple-400" />
                                                                ) : (
                                                                    <LockClosedIcon className="w-4 h-4" />
                                                                )}
                                                            </button>
                                                        </td>
                                                    );
                                                case 'label':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3 text-sm">
                                                            {config.label || config.resourceName}
                                                        </td>
                                                    );
                                                case 'context':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3 text-sm text-gray-400">
                                                            {config.context}
                                                        </td>
                                                    );
                                                case 'namespace':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3 text-sm text-gray-400">
                                                            {config.namespace}
                                                        </td>
                                                    );
                                                case 'type':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3 text-sm">
                                                            <span className="capitalize">{config.resourceType}</span>
                                                        </td>
                                                    );
                                                case 'resource':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3 text-sm">
                                                            <button
                                                                onClick={() => handleViewResource(config)}
                                                                className="text-primary hover:text-primary/80 hover:underline transition-colors"
                                                                title={`View ${config.resourceType}`}
                                                            >
                                                                {config.resourceName}
                                                            </button>
                                                        </td>
                                                    );
                                                case 'localPort':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3 text-sm font-mono">
                                                            {localEndpoint(config)}
                                                        </td>
                                                    );
                                                case 'remotePort':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3 text-sm font-mono">
                                                            {config.remotePort}
                                                        </td>
                                                    );
                                                case 'status':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3">
                                                            <div className="flex flex-col gap-1">
                                                                <StatusText status={status} />
                                                                {configError && (
                                                                    <span className="text-xs text-red-400 truncate block" title={configError}>
                                                                        {configError}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </td>
                                                    );
                                                case 'actions':
                                                    return (
                                                        <td key={col.key} className="px-6 py-3">
                                                            <div className="flex items-center justify-end gap-1">
                                                                <button
                                                                    aria-label={`${active ? 'Stop' : status === 'error' ? 'Retry' : 'Start'} ${config.resourceName} · ${localEndpoint(config)}`}
                                                                    disabled={pending === config.id}
                                                                    onClick={() => handleToggle(config)}
                                                                    className={`p-1.5 rounded transition-colors ${
                                                                        active
                                                                            ? 'text-red-400 hover:bg-red-500/20'
                                                                            : 'text-green-400 hover:bg-green-500/20'
                                                                    }`}
                                                                    title={active ? 'Stop' : status === 'error' ? 'Retry' : 'Start'}
                                                                >
                                                                    {active ? (
                                                                        <StopIcon className="w-4 h-4" />
                                                                    ) : (
                                                                        <PlayIcon className="w-4 h-4" />
                                                                    )}
                                                                </button>
                                                                <button
                                                                    onClick={() => handleOpenBrowser(config)}
                                                                    className={`p-1.5 rounded transition-colors ${
                                                                        running
                                                                            ? 'text-gray-400 hover:text-white hover:bg-white/10'
                                                                            : 'text-gray-600 cursor-not-allowed'
                                                                    }`}
                                                                    title={running ? `Open ${forwardURL(config)}` : 'Start to open in browser'}
                                                                    disabled={!running}
                                                                >
                                                                    <ArrowTopRightOnSquareIcon className="w-4 h-4" />
                                                                </button>
                                                                <button
                                                                    onClick={() => handleEditConfig(config)}
                                                                    className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                                                                    title="Edit port forward"
                                                                >
                                                                    <PencilSquareIcon className="w-4 h-4" />
                                                                </button>
                                                                <button
                                                                    onClick={() => handleDelete(config)}
                                                                    className="p-1.5 text-gray-400 hover:text-red-400 hover:bg-red-500/10 rounded transition-colors"
                                                                    title="Delete"
                                                                >
                                                                    <TrashIcon className="w-4 h-4" />
                                                                </button>
                                                            </div>
                                                        </td>
                                                    );
                                                default:
                                                    return null;
                                            }
                                        })}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </div>

            {/* Dialog */}
            <PortForwardDialog
                open={dialogOpen}
                onOpenChange={(open: any) => {
                    setDialogOpen(open);
                    if (!open) setEditingConfig(null);
                }}
                config={editingConfig}
                failure={editingConfig && (failures[editingConfig.id] || getError(editingConfig.id))}
                onChanged={() => {
                    if (editingConfig) setFailures(prev => ({ ...prev, [editingConfig.id]: '' }));
                    void refresh();
                }}
                contexts={contexts}
                currentContext={currentContext}
            />
        </div>
    );
}
