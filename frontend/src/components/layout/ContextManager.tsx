import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
    TrashIcon,
    PencilSquareIcon,
    XMarkIcon,
    PlusIcon,
    FolderOpenIcon,
    CheckIcon,
    MagnifyingGlassIcon,
    Cog6ToothIcon,
    ArrowTopRightOnSquareIcon,
    WindowIcon,
} from '@heroicons/react/24/outline';
import { useNotification, useK8s, useUI, useContextTabs } from '~/context';
import { contextLinkAttrs } from '~/lib/links/capture';
import { viewLabel } from '~/lib/links/kinds';
import { displayEndpoint, savedNamespaces } from '~/utils/contextTabs';
import { useConfig } from '~/context';
import {
    GetContextDetails,
    TestContextDraft,
    DeleteContext,
    RenameContext,
    SelectKubeconfigFile,
} from 'wailsjs/go/app/App';
import ContextEditor from './ContextEditor';

interface ContextDetail {
    name: string;
    cluster: string;
    server: string;
    authInfo: string;
    namespace: string;
    isActive: boolean;
}

interface ContextManagerProps {
    onClose: () => void;
    onContextsChanged: () => void;
}

export default function ContextManager({ onClose, onContextsChanged }: ContextManagerProps) {
    const [contexts, setContexts] = useState<ContextDetail[]>([]);
    const [loading, setLoading] = useState(true);
    const [renamingContext, setRenamingContext] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const [deletingContext, setDeletingContext] = useState<string | null>(null);
    const [actionLoading, setActionLoading] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [editingContext, setEditingContext] = useState<string | null>(null);
    const { addNotification } = useNotification();
    const { config, setConfig } = useConfig();

    const { currentContext, selectedNamespaces, connectionError, isConnecting } = useK8s();
    const { tabs, detachedTabs, closeTab, activateTab, selectContext, openWindow, redock } = useContextTabs();
    const { bottomTabs, activeView } = useUI();
    const [focus, setFocus] = useState(currentContext);
    const [check, setCheck] = useState<{ name: string; result?: Record<string, string> }>();
    const dialog = React.useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);

    const extraPaths: string[] = config?.kubernetes?.extraKubeconfigPaths || [];

    const filteredContexts = useMemo(() => {
        if (!searchQuery.trim()) return contexts;
        const q = searchQuery.trim().toLowerCase();
        return contexts.filter(ctx =>
            ctx.name.toLowerCase().includes(q) ||
            displayEndpoint(ctx.server).toLowerCase().includes(q) ||
            ctx.authInfo?.toLowerCase().includes(q) || ctx.namespace?.toLowerCase().includes(q) ||
            ctx.cluster.toLowerCase().includes(q)
        );
    }, [contexts, searchQuery]);

    const fetchContexts = useCallback(async () => {
        setCheck(undefined);
        try {
            const details = await GetContextDetails();
            setContexts((details || []).sort((a: ContextDetail, b: ContextDetail) => a.name.localeCompare(b.name)));
        } catch (err: any) {
            addNotification({ type: 'error', title: 'Failed to load contexts', message: String(err) });
        } finally {
            setLoading(false);
        }
    }, [addNotification]);

    useEffect(() => {
        fetchContexts();
    }, [fetchContexts]);

    const handleDelete = async (name: string) => {
        setActionLoading(true);
        try {
            await DeleteContext(name);
            addNotification({ type: 'success', title: 'Context deleted', message: `Removed "${name}"` });
            setDeletingContext(null);
            await fetchContexts();
            onContextsChanged();
        } catch (err: any) {
            addNotification({ type: 'error', title: 'Failed to delete context', message: String(err) });
        } finally {
            setActionLoading(false);
        }
    };

    const handleRename = async (oldName: string) => {
        const newName = renameValue.trim();
        if (!newName || newName === oldName) {
            setRenamingContext(null);
            return;
        }
        setActionLoading(true);
        try {
            await RenameContext(oldName, newName);
            addNotification({ type: 'success', title: 'Context renamed', message: `"${oldName}" → "${newName}"` });
            setRenamingContext(null);
            setFocus(newName);
            await fetchContexts();
            onContextsChanged();
        } catch (err: any) {
            addNotification({ type: 'error', title: 'Failed to rename context', message: String(err) });
        } finally {
            setActionLoading(false);
        }
    };

    const handleAddPath = async () => {
        try {
            const path = await SelectKubeconfigFile();
            if (!path) return; // User canceled
            if (extraPaths.includes(path)) {
                addNotification({ type: 'info', title: 'Already added', message: `"${path}" is already in the list` });
                return;
            }
            const updated = [...extraPaths, path];
            setConfig('kubernetes.extraKubeconfigPaths', updated);
            addNotification({ type: 'success', title: 'Kubeconfig added', message: path });
            // Refresh contexts after a brief delay to allow config to propagate
            setTimeout(async () => {
                await fetchContexts();
                onContextsChanged();
            }, 200);
        } catch (err: any) {
            addNotification({ type: 'error', title: 'Failed to add kubeconfig', message: String(err) });
        }
    };

    const handleRemovePath = (path: string) => {
        const updated = extraPaths.filter(p => p !== path);
        setConfig('kubernetes.extraKubeconfigPaths', updated);
        addNotification({ type: 'success', title: 'Kubeconfig removed', message: path });
        setTimeout(async () => {
            await fetchContexts();
            onContextsChanged();
        }, 200);
    };

    const preview = filteredContexts.find(item => item.name === focus) || filteredContexts[0];
    const open = tabs.find(tab => tab.context === preview?.name);
    const detached = detachedTabs.find(tab => tab.context === preview?.name);
    const active = preview?.name === currentContext;
    const pins = bottomTabs.filter(tab => tab.pinned && (!tab.context || tab.context === preview?.name));
    const scope = active ? selectedNamespaces : preview ? savedNamespaces(preview.name) : [];
    const status = active ? isConnecting ? 'Connecting' : connectionError ? 'Disconnected' : 'Current' :
        detached ? 'Separate window' : open ? 'Open tab' : 'Saved';
    function choose(name: string) {
        setFocus(name);
        setDeletingContext(null);
        setRenamingContext(null);
    }
    function restore(id: string) {
        activateTab(id);
        onClose();
    }
    async function probe(name: string) {
        setCheck({ name });
        try {
            const result = await TestContextDraft(name, {});
            setCheck(previous => previous?.name === name ? { name, result } : previous);
        } catch {
            setCheck({ name, result: { state: 'failed', stage: 'Connection', message: 'Could not run this test' } });
        }
    }
    const editing = editingContext !== null;
    return createPortal(<dialog ref={dialog} className="context-dialog" aria-label={editing ? 'Edit connection' : 'Contexts and pinned tabs'}
        onCancel={event => {
            event.preventDefault();
            if (editing) return;
            if (deletingContext || renamingContext) choose(preview.name);
            else onClose();
        }}
        onKeyDown={event => {
            if (editing || !event.altKey || !/^Digit[1-9]$/.test(event.code)) return;
            const tab = tabs[Number(event.code.slice(-1)) - 1];
            if (tab) { event.preventDefault(); event.stopPropagation(); restore(tab.id); }
        }}>
        {editing ? <ContextEditor contextName={editingContext} onBack={() => setEditingContext(null)}
            onSaved={() => { fetchContexts(); onContextsChanged(); }} /> : <>
            <header className="workspace-page-head">
                <h1>Contexts &amp; pinned tabs</h1>
                <button aria-label="Close context manager" onClick={onClose}><XMarkIcon className="h-4 w-4" /></button>
            </header>
            <div className="context-open-tabs" aria-label="Open workspaces">
                {tabs.map((tab, index) => <div key={tab.id} {...contextLinkAttrs(tab.context)}>
                    <button aria-current={tab.context === currentContext} className="inspection-link" onClick={() => restore(tab.id)}>
                        {index < 9 && <kbd>Alt {index+1}</kbd>} {tab.context} · {viewLabel(tab.view)}
                    </button>
                    {tabs.length > 1 && <button aria-label={`Close ${tab.context} workspace`} onClick={() => closeTab(tab.id)}><XMarkIcon className="h-4 w-4"/></button>}
                </div>)}
                {detachedTabs.map(tab => <div key={tab.id} {...contextLinkAttrs(tab.context)}>
                    <button className="inspection-link" title="Focus window" onClick={() => { selectContext(tab.context, false); onClose(); }}>
                        <WindowIcon className="h-4 w-4" /> {tab.context} · {viewLabel(tab.view)}
                    </button>
                    <button className="inspection-link" aria-label={`Redock ${tab.context} in the main window`}
                        onClick={() => { redock?.(tab.context); onClose(); }}>Redock</button>
                </div>)}
            </div>
            <div className="context-body">
                <section className="context-choices">
                    <label className="relative block p-3">
                        <MagnifyingGlassIcon className="pointer-events-none absolute left-6 top-6 h-4 w-4 text-gray-500"/>
                        <input className="workspace-filter !pl-9 !w-full !h-10" type="search" autoFocus value={searchQuery}
                            aria-label="Search contexts" placeholder="Context, server or identity" onChange={event => {
                                setSearchQuery(event.target.value); setRenamingContext(null); setDeletingContext(null);
                            }} onKeyDown={event => {
                                const next = filteredContexts.indexOf(preview) + (event.key === 'ArrowDown' ? 1 : -1);
                                if (event.key === 'Enter' && preview) {
                                    event.preventDefault();
                                    selectContext(preview.name, event.shiftKey);
                                    onClose();
                                } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && filteredContexts[next]) {
                                    event.preventDefault();
                                    choose(filteredContexts[next].name);
                                    document.getElementById('context-option-' + next)?.scrollIntoView({ block: 'nearest' });
                                }
                            }}/>
                    </label>
                    <div className="overflow-auto min-h-0">
                        {!preview && <p className="px-4 text-sm">{loading ? 'Loading contexts…' : 'No matching contexts'}</p>}
                        {filteredContexts.map((ctx, index) => <button type="button" key={ctx.name} {...contextLinkAttrs(ctx.name)}
                            id={'context-option-' + index} aria-pressed={ctx === preview} onClick={() => choose(ctx.name)}>
                            <b>{ctx.name}{ctx.name === currentContext && <span className="ml-2 inspection-good">Current</span>}</b>
                            <span>{ctx.authInfo || 'No identity'} · {ctx.cluster}</span><span>{displayEndpoint(ctx.server)}</span>
                        </button>)}
                    </div>
                </section>
                {preview && <section className="context-preview" {...contextLinkAttrs(preview.name)}>
                    <div className="inspection-line"><h3>{preview.name}</h3><span className={connectionError && active ? 'inspection-danger' : 'text-xs'}>{status}</span></div>
                    <dl>
                        <dt>Cluster</dt><dd>{preview.cluster}</dd>
                        <dt>Server</dt><dd>{displayEndpoint(preview.server)}</dd>
                        <dt>Identity</dt><dd>{preview.authInfo || 'None configured'}</dd>
                        <dt>Default</dt><dd>{preview.namespace || 'default'}</dd>
                        <dt>Workspace</dt><dd>{viewLabel(detached?.view || open?.view || activeView)} · {scope.includes('*') ? 'All namespaces' : scope.join(', ')}</dd>
                        <dt>Pinned</dt><dd>{pins.map(tab => tab.title).join(' · ') || 'No pinned tabs'}</dd>
                    </dl>
                    <div className="inspection-line">
                        <button className="workspace-control primary" onClick={() => { selectContext(preview.name, false); onClose(); }}>
                            {detached ? 'Focus window' : open ? 'Restore workspace' : 'Switch context'}
                        </button>
                        {!open && !detached && <button className="workspace-control" onClick={() => { selectContext(preview.name, true); onClose(); }}>Open in new tab</button>}
                        {detached && <button className="workspace-control" onClick={() => { redock?.(preview.name); onClose(); }}>Redock</button>}
                        {!detached && openWindow && (!active || tabs.length > 1) && <button className="workspace-control"
                            onClick={() => { openWindow(preview.name); onClose(); }}>
                            <ArrowTopRightOnSquareIcon className="h-4 w-4" />{open ? 'Move to new window' : 'Open in new window'}
                        </button>}
                    </div>
                    <div className="inspection-line">
                        <button className="workspace-control" disabled={!!check && !check.result} onClick={() => probe(preview.name)}>Test connection</button>
                        <button className="workspace-control" disabled={!!detached} onClick={() => setEditingContext(preview.name)}><Cog6ToothIcon className="h-4 w-4"/>Edit connection</button>
                    </div>
                    {check?.name === preview.name && <p className={`inspection-message ${check.result?.state === 'failed' ? 'warning' : ''}`} role="status">
                        {check.result ? check.result.stage + ' · ' + check.result.message : 'Testing connection…'}
                    </p>}
                    {detached ? <p>Redock to edit this connection.</p> : renamingContext === preview.name ? <form className="inspection-line" onSubmit={event => { event.preventDefault(); handleRename(preview.name); }}>
                        <input aria-label="New context name" autoFocus value={renameValue} onChange={e => setRenameValue(e.target.value)} className="workspace-filter" />
                        <button className="workspace-control" disabled={!renameValue.trim() || actionLoading}><CheckIcon className="h-4 w-4"/>Save name</button>
                        <button type="button" onClick={() => setRenamingContext(null)}>Cancel</button>
                    </form> : deletingContext === preview.name ? <div className="inspection-line">
                        <p>Remove {preview.name} from kubeconfig?</p>
                        <button className="workspace-control inspection-danger" disabled={actionLoading || active} onClick={() => handleDelete(preview.name)}>Delete</button>
                        <button onClick={() => setDeletingContext(null)}>Cancel</button>
                    </div> : <div className="inspection-line">
                        <button className="inspection-link" onClick={() => { setRenamingContext(preview.name); setRenameValue(preview.name); }}>
                            <PencilSquareIcon className="h-4 w-4"/> Rename
                        </button>
                        <button className="inspection-link" disabled={active || preview.isActive} title={active ? 'Switch away before deleting this context' : undefined}
                            onClick={() => setDeletingContext(preview.name)}><TrashIcon className="h-4 w-4"/> Remove</button>
                    </div>}
                </section>}
            </div>
            <details className="context-files">
                <summary>Kubeconfig files · {extraPaths.length + 1}</summary>
                <div className="inspection-line"><FolderOpenIcon className="h-4 w-4"/> ~/.kube/config · Default</div>
                {extraPaths.map(path => <div className="inspection-line" key={path}><span className="break-all">{path}</span>
                    <button className="inspection-link" onClick={() => handleRemovePath(path)} aria-label={'Remove ' + path}>Remove</button>
                </div>)}
                <button className="workspace-control mt-2" onClick={handleAddPath}><PlusIcon className="h-4 w-4"/>Add kubeconfig file…</button>
            </details>
        </>}
    </dialog>, document.body);
}
