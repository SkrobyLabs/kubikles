import React, { useMemo, useState, useCallback, useEffect } from 'react';
import {
    EllipsisVerticalIcon,
    ArrowPathIcon,
    PlusIcon,
    TrashIcon,
    ArrowUpIcon,
    ArrowDownIcon,
    CloudIcon,
    ServerIcon,
    ArrowRightStartOnRectangleIcon,
    ArrowLeftOnRectangleIcon,
    CheckCircleIcon,
    XCircleIcon
} from '@heroicons/react/24/outline';
import ResourceList from '~/components/shared/ResourceList';
import {
    ListHelmRepositories,
    RemoveHelmRepository,
    UpdateHelmRepository,
    UpdateAllHelmRepositories,
    SetHelmRepositoryPriority,
    ListOCIRegistries,
    LoginACRWithAzureCLI,
    LogoutOCIRegistry,
    SetOCIRegistryPriority,
    RemoveOCIRegistry
} from 'wailsjs/go/app/App';
import HelmRepoAddDialog from './HelmRepoAddDialog';
import { formatAge } from '~/utils/formatting';
import { GetHelmCachedCharts } from 'wailsjs/go/app/App';
import { ReadNotice, useRelated } from '~/components/shared/inspection/related';
import { ResultTable } from '~/components/shared/inspection/ResultTable';
import { useNotification } from '~/context';
import { useUI } from '~/context';

export default function HelmRepoList({ isVisible }: { isVisible: boolean }) {
    const [repos, setRepos] = useState<any[]>([]);
    const [ociRegistries, setOciRegistries] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [showAddDialog, setShowAddDialog] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [failure, setFailure] = useState('');
    const [updatingRepo, setUpdatingRepo] = useState<any>(null);
    const [loggingIn, setLoggingIn] = useState<any>(null);
    const { addNotification } = useNotification();
    const { openModal, closeModal, openTab } = useUI();

    const fetchData = useCallback(async () => {
        if (!isVisible) return;
        setLoading(true);
        try {
            const [repoData, ociData] = await Promise.allSettled([
                ListHelmRepositories(),
                ListOCIRegistries()
            ]);
            if (repoData.status === 'fulfilled') setRepos(repoData.value || []);
            if (ociData.status === 'fulfilled') setOciRegistries(ociData.value || []);
            setFailure([repoData.status === 'rejected' && 'Helm repositories unavailable',
                ociData.status === 'rejected' && 'OCI registry list unavailable'].filter(Boolean).join(' · '));
        } catch (err: any) {
            console.error('Failed to fetch chart sources:', err);
            addNotification({
                type: 'error',
                title: 'Failed to fetch chart sources',
                message: err?.message || String(err)
            });
        } finally {
            setLoading(false);
        }
    }, [isVisible, addNotification]);

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    const handleUpdateRepo = useCallback(async (repo: any) => {
        setUpdatingRepo(repo.name);
        try {
            await UpdateHelmRepository(repo.name);
            setErrors(previous => ({ ...previous, [repo.name]: '' }));
            await fetchData();
            addNotification({
                type: 'success',
                title: 'Repository updated',
                message: `Successfully updated index for ${repo.name}`
            });
        } catch (err: any) {
            setErrors(previous => ({ ...previous, [repo.name]: err?.message || String(err) }));
            addNotification({
                type: 'error',
                title: 'Failed to update repository',
                message: err?.message || String(err)
            });
            return err?.message || String(err);
        } finally {
            setUpdatingRepo(null);
        }
    }, [addNotification, fetchData]);

    const handleUpdateAll = useCallback(async () => {
        setLoading(true);
        try {
            await UpdateAllHelmRepositories();
            setErrors({});
            await fetchData();
            addNotification({
                type: 'success',
                title: 'Repositories updated',
                message: 'Successfully updated all repository indexes'
            });
        } catch (err: any) {
            console.error('Failed to update repositories:', err);
            addNotification({
                type: 'error',
                title: 'Failed to update repositories',
                message: err?.message || String(err)
            });
        } finally {
            setLoading(false);
        }
    }, [addNotification, fetchData]);

    const handleRemoveRepo = useCallback((repo: any) => {
        openModal({
            pluginId: 'helm',
            title: `Remove ${repo.name}`,
            content: `Are you sure you want to remove repository "${repo.name}"?`,
            confirmText: 'Remove',
            confirmStyle: 'danger',
            onConfirm: async () => {
                try {
                    await RemoveHelmRepository(repo.name);
                    addNotification({
                        type: 'success',
                        title: 'Repository removed',
                        message: `Successfully removed ${repo.name}`
                    });
                    closeModal();
                    fetchData();
                } catch (err: any) {
                    console.error('Failed to remove repository:', err);
                    addNotification({
                        type: 'error',
                        title: 'Failed to remove repository',
                        message: err?.message || String(err)
                    });
                }
            }
        });
    }, [openModal, closeModal, fetchData, addNotification]);

    const handleChangePriority = useCallback(async (item: any, delta: number) => {
        const newPriority = Math.max(0, item.priority + delta);
        try {
            if (item.type === 'oci') {
                await SetOCIRegistryPriority(item.url, newPriority);
            } else {
                await SetHelmRepositoryPriority(item.name, newPriority);
            }
            fetchData();
        } catch (err: any) {
            console.error('Failed to update priority:', err);
            addNotification({
                type: 'error',
                title: 'Failed to update priority',
                message: err?.message || String(err)
            });
        }
    }, [fetchData, addNotification]);

    const handleACRLogin = useCallback(async (registry: any) => {
        setLoggingIn(registry.url);
        try {
            await LoginACRWithAzureCLI(registry.url);
            addNotification({
                type: 'success',
                title: 'Logged in to ACR',
                message: `Successfully authenticated to ${registry.url}`
            });
            fetchData();
        } catch (err: any) {
            console.error('Failed to login to ACR:', err);
            addNotification({
                type: 'error',
                title: 'Failed to login to ACR',
                message: err?.message || String(err)
            });
        } finally {
            setLoggingIn(null);
        }
    }, [addNotification, fetchData]);

    const handleOCILogout = useCallback((registry: any) => {
        openModal({
            pluginId: 'helm',
            title: `Logout from ${registry.url}`,
            content: `Are you sure you want to logout from "${registry.url}"? You will need to re-authenticate to pull charts from this registry.`,
            confirmText: 'Logout',
            confirmStyle: 'danger',
            onConfirm: async () => {
                try {
                    await LogoutOCIRegistry(registry.url);
                    addNotification({
                        type: 'success',
                        title: 'Logged out',
                        message: `Successfully logged out from ${registry.url}`
                    });
                    closeModal();
                    fetchData();
                } catch (err: any) {
                    addNotification({
                        type: 'error',
                        title: 'Failed to logout',
                        message: err?.message || String(err)
                    });
                }
            }
        });
    }, [openModal, closeModal, addNotification, fetchData]);

    const handleOCIRemove = useCallback((registry: any) => {
        openModal({
            pluginId: 'helm',
            title: `Remove ${registry.name}`,
            content: `Are you sure you want to remove "${registry.url}"? This will logout and remove the registry from the list.`,
            confirmText: 'Remove',
            confirmStyle: 'danger',
            onConfirm: async () => {
                try {
                    await RemoveOCIRegistry(registry.url);
                    addNotification({
                        type: 'success',
                        title: 'Registry removed',
                        message: `Successfully removed ${registry.url}`
                    });
                    closeModal();
                    fetchData();
                } catch (err: any) {
                    addNotification({
                        type: 'error',
                        title: 'Failed to remove registry',
                        message: err?.message || String(err)
                    });
                }
            }
        });
    }, [openModal, closeModal, addNotification, fetchData]);

    const handleAddSuccess = useCallback(() => {
        setShowAddDialog(false);
        fetchData();
    }, [fetchData]);

    // Combine repos and OCI registries into a single list
    const combinedData = useMemo(() => {
        const httpRepos = repos.map((r: any) => ({
            ...r,
            type: 'http',
            error: errors[r.name],
            metadata: {
                uid: `http-${r.name}`,
                name: r.name
            }
        }));

        const ociRepos = ociRegistries.map((r: any) => ({
            name: r.url.replace(/^https?:\/\//, '').split('/')[0], // Extract hostname as name
            url: r.url,
            priority: r.priority,
            type: 'oci',
            isAcr: r.isAcr,
            authenticated: r.authenticated,
            username: r.username,
            metadata: {
                uid: `oci-${r.url}`,
                name: r.url
            }
        }));

        return [...httpRepos, ...ociRepos];
    }, [repos, ociRegistries, errors]);

    const columns = useMemo(() => [
        {
            key: 'priority',
            label: '#',
            width: '60px',
            render: (item: any) => (
                <div className="flex items-center gap-1">
                    <span className="text-gray-400 font-mono text-xs">{item.priority}</span>
                    <div className="flex flex-col">
                        <button
                            onClick={(e) => { e.stopPropagation(); handleChangePriority(item, -10); }}
                            className="p-0.5 text-gray-500 hover:text-white transition-colors"
                            title="Increase priority (lower number)"
                        >
                            <ArrowUpIcon className="h-3 w-3" />
                        </button>
                        <button
                            onClick={(e) => { e.stopPropagation(); handleChangePriority(item, 10); }}
                            className="p-0.5 text-gray-500 hover:text-white transition-colors"
                            title="Decrease priority (higher number)"
                        >
                            <ArrowDownIcon className="h-3 w-3" />
                        </button>
                    </div>
                </div>
            ),
            getValue: (item: any) => item.priority,
            initialSort: 'asc'
        },
        {
            key: 'type',
            label: 'Type',
            width: '80px',
            render: (item: any) => (
                <div className="flex items-center gap-1.5">
                    {item.type === 'oci' ? (
                        <>
                            {item.isAcr ? (
                                <CloudIcon className="h-4 w-4 text-blue-400" title="Azure Container Registry" />
                            ) : (
                                <CloudIcon className="h-4 w-4 text-purple-400" title="OCI Registry" />
                            )}
                            <span className="text-xs text-gray-400">OCI</span>
                        </>
                    ) : (
                        <>
                            <ServerIcon className="h-4 w-4 text-gray-400" />
                            <span className="text-xs text-gray-400">HTTP</span>
                        </>
                    )}
                </div>
            ),
            getValue: (item: any) => item.type
        },
        {
            key: 'name',
            label: 'Name',
            render: (item: any) => (
                <span className="font-medium">{item.name}</span>
            ),
            getValue: (item: any) => item.name
        },
        {
            key: 'url',
            label: 'URL',
            render: (item: any) => (
                <span className="font-mono text-xs text-gray-400 truncate block max-w-md" title={item.url}>
                    {item.url}
                </span>
            ),
            getValue: (item: any) => item.url
        },
        {
            key: 'status',
            label: 'Sign-in',
            width: '120px',
            render: (item: any) => {
                if (item.type === 'http') {
                    return <span className="text-xs text-gray-500">{item.authentication || 'Unknown'}</span>;
                }
                return (
                    <div className="flex items-center gap-1.5">
                        {item.authenticated ? (
                            <>
                                <CheckCircleIcon className="h-4 w-4 text-green-400" />
                                <span className="text-green-400 text-xs">Authenticated</span>
                            </>
                        ) : (
                            <>
                                <XCircleIcon className="h-4 w-4 text-gray-500" />
                                <span className="text-gray-500 text-xs">Not logged in</span>
                            </>
                        )}
                    </div>
                );
            },
            getValue: (item: any) => item.type === 'http' ? item.authentication : item.authenticated ? 'Signed in' : 'Signed out'
        },
        {
            key: 'indexAt',
            label: 'Cached index',
            render: (item: any) => item.type === 'http' ? <span title={item.indexAt || undefined}>
                {item.indexAt ? formatAge(item.indexAt) : 'No index'}</span> : 'On demand',
            getValue: (item: any) => item.indexAt || ''
        },
        {
            key: 'refresh',
            label: 'Refresh',
            render: (item: any) => item.type !== 'http' ? '—' : <span className={item.error ? 'inspection-warning' : ''} title={item.error}>
                {updatingRepo === item.name ? 'Updating…' : item.error ? 'Failed · retry' : item.indexAt ? 'Cached' : 'Unknown'}
            </span>,
            getValue: (item: any) => item.error || ''
        },
        {
            key: 'actions',
            label: <EllipsisVerticalIcon className="h-5 w-5" />,
            align: 'center',
            width: '140px',
            render: (item: any) => (
                <div className="flex items-center justify-center gap-1">
                    {item.type === 'http' ? (
                        // HTTP repo actions
                        <>
                            <button
                                onClick={(e) => { e.stopPropagation(); handleUpdateRepo(item); }}
                                disabled={!!updatingRepo || loading}
                                className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors disabled:opacity-50"
                                title="Update repository index"
                            >
                                <ArrowPathIcon className={`h-4 w-4 ${updatingRepo === item.name ? 'animate-spin' : ''}`} />
                            </button>
                            <button
                                onClick={(e) => { e.stopPropagation(); handleRemoveRepo(item); }}
                                className="p-1.5 text-gray-400 hover:text-red-400 hover:bg-white/10 rounded transition-colors"
                                title="Remove repository"
                            >
                                <TrashIcon className="h-4 w-4" />
                            </button>
                        </>
                    ) : (
                        // OCI registry actions
                        <>
                            {item.isAcr && !item.authenticated && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); handleACRLogin(item); }}
                                    disabled={loggingIn === item.url}
                                    className="p-1.5 text-blue-400 hover:text-blue-300 hover:bg-blue-400/10 rounded transition-colors disabled:opacity-50"
                                    title="Login with Azure CLI"
                                >
                                    {loggingIn === item.url ? (
                                        <ArrowPathIcon className="h-4 w-4 animate-spin" />
                                    ) : (
                                        <ArrowLeftOnRectangleIcon className="h-4 w-4" />
                                    )}
                                </button>
                            )}
                            {item.authenticated && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); handleOCILogout(item); }}
                                    className="p-1.5 text-gray-400 hover:text-yellow-400 hover:bg-white/10 rounded transition-colors"
                                    title="Logout"
                                >
                                    <ArrowRightStartOnRectangleIcon className="h-4 w-4" />
                                </button>
                            )}
                            <button
                                onClick={(e) => { e.stopPropagation(); handleOCIRemove(item); }}
                                className="p-1.5 text-gray-400 hover:text-red-400 hover:bg-white/10 rounded transition-colors"
                                title="Remove registry"
                            >
                                <TrashIcon className="h-4 w-4" />
                            </button>
                        </>
                    )}
                </div>
            ),
            isColumnSelector: true,
            disableSort: true
        },
    ], [handleUpdateRepo, handleRemoveRepo, handleChangePriority, handleACRLogin, handleOCILogout, handleOCIRemove, updatingRepo, loggingIn]);

    const inspect = (item: any) => {
        if (item.type === 'oci') {
            setRegistry(item.name);
            setShowAddDialog(true);
            return;
        }
        openTab({
            id: 'helm/index/' + item.name, title: item.name, pluginId: 'helm',
            content: <CachedVersions repo={item} onRefresh={handleUpdateRepo} />,
        });
    };
    const [registry, setRegistry] = useState('');
    const customActions = (
        <div className="flex items-center gap-2">
            <button
                onClick={handleUpdateAll}
                disabled={loading || !!updatingRepo}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-surface hover:bg-white/10 border border-border rounded-md transition-colors disabled:opacity-50"
                title="Update all repository indexes"
            >
                <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                Update All
            </button>
            <button
                onClick={() => { setRegistry(''); setShowAddDialog(true); }}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-surface hover:bg-white/10 border border-border rounded-md transition-colors"
            >
                <PlusIcon className="h-4 w-4" />
                Add source
            </button>
        </div>
    );

    return (
        <>
            {failure && <p role="alert" className="inspection-message warning px-4">{failure} · Showing the last available data.</p>}
            <ResourceList
                title="Chart Sources"
                onRowClick={inspect}
                columns={columns}
                data={combinedData}
                isLoading={loading}
                showNamespaceSelector={false}
                initialSort={{ key: 'priority', direction: 'asc' }}
                resourceType="chartsources"
                onRefresh={fetchData}
                customHeaderActions={customActions}
            />

            {showAddDialog && (
                <HelmRepoAddDialog registryHost={registry}
                    onClose={() => setShowAddDialog(false)}
                    onSuccess={handleAddSuccess}
                />
            )}

        </>
    );
}

function CachedVersions({ repo, onRefresh }: { repo: any; onRefresh: (repo: any) => Promise<string | undefined> }) {
    const [query, search] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(repo.error || '');
    const [age, setAge] = useState(repo.indexAt);
    const index = useRelated<any>('helm-cache/' + repo.name, true, () => GetHelmCachedCharts(repo.name));
    const result = useMemo(() => {
        const term = query.toLowerCase().trim();
        const rows: { name: string; version: string }[] = [];
        for (const [name, versions] of Object.entries(index.value?.charts || {}) as [string, string[]][]) {
            for (const version of versions) {
                if ((name + ' ' + version).toLowerCase().includes(term)) rows.push({ name, version });
            }
        }
        return rows;
    }, [index.value, query]);
    const update = async () => {
        setBusy(true);
        try {
            const failure = await onRefresh(repo);
            if (failure) { setError(failure); return; }
            setError('');
            setAge(new Date().toISOString());
            index.reload();
        } catch (e: any) {
            setError(e?.message || String(e));
        } finally { setBusy(false); }
    };
    return <div className="object-details flex h-full flex-col bg-background">
        <header className="object-heading"><div className="object-heading-content">
            <h2 className="object-title">{repo.name}<span className="object-subtitle">{repo.url}</span></h2>
            <button className="workspace-control" onClick={update} disabled={busy}>{busy ? 'Updating…' : error ? 'Retry update' : 'Update index'}</button>
        </div></header>
        <div className="flex-1 min-h-0 overflow-auto p-4">
            <section className="inspection-card">
                <div className="inspection-line">
                    <h3>Cached versions · {result.length}</h3><span title={age}>{age ? formatAge(age) + ' old' : 'Age unknown'}</span>
                </div>
                {error && <p className="inspection-message warning" role="alert">Refresh failed · {error}</p>}
                <ReadNotice state={index} resource="cached index" />
                <input className="data-field mb-3 w-full" type="search" placeholder="Find a chart or version" value={query}
                    onChange={e => search(e.target.value)} aria-label="Find a chart or version" />
                {index.value && <ResultTable title="Cached versions" headers={['Chart', 'Version']} key={query}
                    rows={result} render={(row, i) => <tr key={i}><td>{row.name}</td><td>{row.version}</td></tr>} />}
            </section>
        </div>
    </div>;
}
