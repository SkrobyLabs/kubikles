import { IsDebugClusterEnabled } from 'wailsjs/go/app/App';
import React, { useEffect, useRef, useState } from 'react';
import { Bars3Icon, CommandLineIcon, FolderIcon, GlobeAltIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useContextTabs, useK8s, useUI } from '~/context';
import { isNamespacedView, viewLabel } from '~/lib/links/kinds';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import { isMacPlatform } from '~/utils/platform';
import { NotificationInbox } from './NotificationInbox';
import { EvidenceButton } from './Evidence';
import { contextColor } from '~/utils/contextTabs';

interface Props {
    navigation: boolean;
    onNavigation: () => void;
    onCommands: () => void;
}

export default function ContextTabStrip({ navigation, onNavigation, onCommands }: Props) {
    const { tabs, activeTabId, isMulti, activateTab, closeTab } = useContextTabs();
    const { activeView } = useUI();
    const { selectedNamespaces, connectionError, isConnecting } = useK8s();
    const [hasSimulation, setHasSimulation] = useState(false);
    useEffect(() => { IsDebugClusterEnabled().then(setHasSimulation).catch(() => {}); }, []);
    const selected = useRef<HTMLDivElement>(null);
    const namespaced = isNamespacedView(activeView);
    const all = selectedNamespaces.includes('*');
    const scope = namespaced ? all ? 'All namespaces' : selectedNamespaces.length === 1
        ? selectedNamespaces[0] : `${selectedNamespaces.length} namespaces` : 'Cluster scope';
    const ScopeIcon = namespaced ? FolderIcon : GlobeAltIcon;
    const mac = isMacPlatform();
    const nativeMac = !isInServerMode() && mac;
    const shortcut = mac ? '⌘ ⇧ P' : 'Ctrl ⇧ P';

    useEffect(() => {
        selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [activeTabId]);

    return (
        <div className="context-strip titlebar-drag" data-native-mac={nativeMac}>
            <button className="strip-button no-drag" type="button" aria-label="Toggle navigation" title="Toggle navigation"
                onClick={onNavigation} aria-expanded={navigation} aria-controls="workspace-navigation">
                <Bars3Icon />
            </button>
            <div className="context-tabs no-drag" role="tablist" aria-label="Context tabs">
                {tabs.map((tab, index) => {
                    const active = tab.id === activeTabId;
                    const debug = hasSimulation && tab.context === 'debug-cluster';
                    return (
                        <div key={tab.id} role="tab" ref={active ? selected : undefined}
                            className="context-tab" data-simulation={debug} tabIndex={active ? 0 : -1}
                            aria-selected={active} title={`${tab.context} — ${viewLabel(tab.view)}`}
                            onClick={() => activateTab(tab.id)}
                            onKeyDown={e => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') activateTab(tab.id);
                                else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                                    const next = (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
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
                            {isMulti && <button type="button" onClick={e => { e.stopPropagation(); closeTab(tab.id); }}
                                aria-label={`Close ${tab.context}`} title="Close context tab"><XMarkIcon /></button>}
                        </div>
                    );
                })}
            </div>
            <span className="context-scope" title={namespaced && !all ? selectedNamespaces.join(', ') : scope}>
                <ScopeIcon /> <span className="truncate">{scope}</span>
            </span>
            <span className="flex-1"/>
            {(connectionError || isConnecting) && <span className="text-xs px-2" role="status">
                {isConnecting ? 'Connecting…' : 'Disconnected'}
            </span>}
            <NotificationInbox />
            <EvidenceButton />
            <button className="strip-button strip-commands no-drag" type="button" aria-label="Open command palette"
                onClick={onCommands} title={`Command palette (${shortcut})`}>
                <CommandLineIcon /> <span>Commands</span> <kbd>{shortcut}</kbd>
            </button>
        </div>
    );
}
