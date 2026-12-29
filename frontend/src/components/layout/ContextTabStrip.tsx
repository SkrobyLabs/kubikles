import { GetContextDetails, IsDebugClusterEnabled } from 'wailsjs/go/app/App';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownLeftIcon, ArrowTopRightOnSquareIcon, CommandLineIcon, FolderIcon, GlobeAltIcon, UserIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useContextTabs, useK8s, useUI } from '~/context';
import { isNamespacedView, viewLabel } from '~/lib/links/kinds';
import { NavigationToggle } from './WorkspaceNavigation';
import { NotificationInbox } from './NotificationInbox';
import { EvidenceButton } from './Evidence';
import { contextColor } from '~/utils/contextTabs';

interface Props {
    navigation: boolean;
    jumpShortcut: string;
    onNavigation: () => void;
    onCommands: () => void;
}

export default function ContextTabStrip({ navigation, onNavigation, onCommands, jumpShortcut }: Props) {
    const { tabs, activeTabId, isMulti, activateTab, closeTab, openWindow, windowContext, redock } = useContextTabs();
    const { activeView } = useUI();
    const { currentContext, selectedNamespaces, connectionError, isConnecting, lastRefresh } = useK8s();
    const current = tabs.find(tab => tab.id === activeTabId);
    const [account, setAccount] = useState<{ context: string; alias: string }>();
    const [hasSimulation, setHasSimulation] = useState(false);
    useEffect(() => { IsDebugClusterEnabled().then(setHasSimulation).catch(() => {}); }, []);
    const selected = useRef<HTMLDivElement>(null);
    const connected = !isConnecting && !connectionError && current?.context === currentContext &&
        !(hasSimulation && currentContext === 'debug-cluster');
    const alias = connected && account && account.context === currentContext ? account.alias : undefined;

    useEffect(() => {
        setAccount(undefined);
        if (!connected || !currentContext) return;
        let active = true;
        // authInfo is the kubeconfig entry name. Never read full context
        // credentials or imply that the API server resolved this username.
        void GetContextDetails().then((details: { name: string; authInfo?: string }[] | null) => {
            const entry = details?.find(detail => detail.name === currentContext);
            if (active && entry?.authInfo) setAccount({ context: currentContext, alias: entry.authInfo });
        }).catch(() => { /* Hosts may disallow reading kubeconfig metadata. */ });
        return () => { active = false; };
    }, [connected, currentContext, lastRefresh]);

    function closeFromKeyboard(id: string) {
        closeTab(id);
        requestAnimationFrame(() => selected.current?.focus());
    }
    const namespaced = isNamespacedView(activeView);
    const all = selectedNamespaces.includes('*');
    const scope = namespaced ? all ? 'All namespaces' : selectedNamespaces.length === 1
        ? selectedNamespaces[0] : `${selectedNamespaces.length} namespaces` : 'Cluster scope';
    const ScopeIcon = namespaced ? FolderIcon : GlobeAltIcon;

    useEffect(() => {
        selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [activeTabId]);

    return (
        <div className="context-strip titlebar-drag">
            {!navigation && <NavigationToggle expanded={false} toggle={onNavigation} />}
            <div className="context-tabs no-drag" role="tablist" aria-label="Context tabs">
                {tabs.map((tab, index) => {
                    const active = tab.id === activeTabId;
                    const debug = hasSimulation && tab.context === 'debug-cluster';
                    return (
                        <div key={tab.id} role="tab" ref={active ? selected : undefined}
                            className="context-tab" data-simulation={debug} tabIndex={active ? 0 : -1}
                            aria-selected={active} aria-keyshortcuts={isMulti ? 'Delete' : undefined} title={`${tab.context} — ${viewLabel(tab.view)}`}
                            onClick={() => activateTab(tab.id)}
                            onKeyDown={e => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') activateTab(tab.id);
                                else if (e.key === 'Delete' && isMulti) closeFromKeyboard(tab.id);
                                else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
                                    const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 :
                                        (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                                    activateTab(tabs[next].id);
                                    requestAnimationFrame(() => selected.current?.focus());
                                } else return;
                                e.preventDefault();
                            }}
                            onAuxClick={e => {
                                if (e.button !== 1 || !isMulti) return;
                                e.preventDefault();
                                closeTab(tab.id);
                            }}>
                            <span className="context-swatch" style={{ backgroundColor: contextColor(tab.context) }} />
                            <span className="truncate">{tab.context}</span>
                            {debug && <strong>Simulation</strong>}
                            {isMulti && openWindow && <button type="button" className="context-tab-undock"
                                aria-label={`Move ${tab.context} to a new window`} title="Move to new window"
                                tabIndex={active ? 0 : -1}
                                onClick={event => { event.stopPropagation(); openWindow(tab.context); }}>
                                <ArrowTopRightOnSquareIcon />
                            </button>}
                            {isMulti && <span aria-hidden="true" className="context-tab-close"
                                onClick={e => { e.stopPropagation(); closeTab(tab.id); }} title="Close context tab"><XMarkIcon /></span>}
                        </div>
                    );
                })}
            </div>
            {redock && windowContext && <button type="button" className="strip-button strip-redock no-drag"
                aria-label={`Redock ${windowContext} in the main window`} title="Redock in main window"
                onClick={() => redock(windowContext)}>
                <ArrowDownLeftIcon /><span>Redock</span>
            </button>}
            {isMulti && current && <button type="button" key={current.id} className="tab-key-close no-drag"
                aria-label={`Close ${current.context}`} onClick={() => closeFromKeyboard(current.id)}>Close context</button>}
            <span className="context-scope" title={namespaced && !all ? selectedNamespaces.join(', ') : scope}>
                <ScopeIcon /> <span className="truncate">{scope}</span>
            </span>
            {alias && <span className="context-scope context-account no-drag" title={`Kubeconfig identity · ${alias}`}>
                <UserIcon /><span className="truncate"><span className="sr-only">Kubeconfig identity </span>{alias}</span>
            </span>}
            <span className="flex-1"/>
            {(connectionError || isConnecting) && <span className="text-xs px-2" role="status">
                {isConnecting ? 'Connecting…' : 'Disconnected'}
            </span>}
            <NotificationInbox />
            <EvidenceButton />
            <button className="strip-button strip-commands no-drag" type="button" aria-label="Open command palette"
                onClick={onCommands} title={`Command palette (${jumpShortcut})`}>
                <CommandLineIcon />{!navigation && <><span>Commands</span><kbd>{jumpShortcut}</kbd></>}
            </button>
        </div>
    );
}
