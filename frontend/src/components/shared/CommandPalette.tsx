import { usePluginPanels, usePlugins } from '~/plugins/PluginHost';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { BrowserOpenURL } from 'wailsjs/runtime/runtime';
import { useCommandPaletteItems } from '~/hooks/useCommandPaletteItems';
import { useUI, useConfig, useK8s } from '~/context';
import { usePerformancePanel } from '~/hooks/usePerformancePanel';
import { useDebugLogs } from '~/hooks/useDebugLogs';
import { requestCopyCurrent, requestOpenFromClipboard, requestTabCopy, requestFollowLink } from '~/lib/links/bus';
import { actionsForKind, isNamespacedView, viewLabel, type LinkAction } from '~/lib/links/kinds';
import { usePluginPages } from '~/plugins/pages';

type Command = {
    id: string;
    label: string;
    group: string;
    scope: string;
    description?: string;
    reason?: string;
    object?: boolean;
    run: () => void;
};

const actionNames: Partial<Record<LinkAction, string>> = {
    details: 'Open details', edit: 'Edit YAML', logs: 'View logs', deps: 'Show dependencies', files: 'Browse files',
};

function rank(command: Command, search: string) {
    if (!search) return command.object ? 1 : 0;
    const label = command.label.toLowerCase();
    const path = (command.group + ' ' + (command.description || '')).toLowerCase();
    const score = label === search ? 100 : label.startsWith(search) ? 80 : label.includes(search) ? 60 :
        path.includes(search) ? 40 : command.object && command.scope.toLowerCase().includes(search) ? 20 : -1;
    return score < 0 ? -1 : score + (command.object ? 10 : 0);
}

export default function CommandPalette({ isOpen, onClose, onCreateResource }: {
    isOpen: boolean; onClose: () => void; onCreateResource?: () => void;
}) {
    const { setActiveView, activeView, activeTabId, bottomTabs, togglePinTab, openDiagnostic } = useUI();
    const { currentContext, selectedNamespaces, connectionError, isConnecting } = useK8s();
    const { active } = usePlugins();
    const { offline, available } = usePluginPages();
    const { toggle } = usePluginPanels();
    const { openConfigEditor } = useConfig();
    const { openPerformancePanel } = usePerformancePanel();
    const { toggleDebug } = useDebugLogs();
    const { items: navigation, loading } = useCommandPaletteItems();
    const [query, setQuery] = useState('');
    const [index, setIndex] = useState(0);
    const input = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const invoking = useRef<HTMLElement | null>(null);
    const tab = bottomTabs.find(item => item.id === activeTabId);
    const destination = tab?.linkTarget;
    const blocked = connectionError ? 'Reconnect to the cluster to continue' : isConnecting ? 'Waiting for the cluster connection' : !currentContext ? 'Select a context first' : undefined;
    const scope = selectedNamespaces.includes('*') ? 'All namespaces' : selectedNamespaces.join(', ');

    const commands = useMemo(() => {
        if (!isOpen) return [];
        const choices: Command[] = [];
        if (tab && destination) {
            const { kind, name, namespace, view } = destination;
            const context = tab.context || currentContext;
            const target = [context, namespace, kind, name].filter(Boolean).join(' / ');
            const reason = context !== currentContext ? 'Switch to ' + context + ' to use this tab' :
                tab.needsReopen ? 'Reopen this object from a refreshed list' : blocked;
            const add = (id: string, label: string, run: () => void, disabled = reason) => {
                choices.push({ id: 'object:' + id, label, group: kind + ' · ' + name, scope: target, reason: disabled, object: true, run });
            };
            for (const action of actionsForKind(kind, view)) {
                const label = actionNames[action];
                if (!label || (action === 'files' && !active.some(plugin => plugin.PodFiles))) continue;
                add(action, label, () => requestFollowLink({ target: 'tab', cluster: { context }, view, action,
                    resource: { name, kind, namespace, uid: tab.resourceMeta?.uid }, namespaces: namespace ? [namespace] : undefined }));
            }
            if (kind === 'Pod' && view === 'pods' && available('flow-timeline')) {
                add('timeline', 'Analyze flow timeline', () => openDiagnostic('flow-timeline', { resourceType: 'pod', name, namespace }));
            }
            add('pin', tab.pinned ? 'Unpin tab' : 'Pin tab', () => togglePinTab(tab.id), '');
            add('link', 'Copy resource link', () => requestTabCopy(tab.id), '');
        }
        if (onCreateResource) choices.push({ id: 'create', label: 'Create Resource', group: 'Actions',
            scope: [currentContext, scope].filter(Boolean).join(' / '), description: 'Open a draft from ' + viewLabel(activeView),
            reason: blocked, run: onCreateResource });
        for (const item of navigation) {
            const group = item.path.split(' > ').slice(0, -1).join(' / ');
            choices.push({ id: 'view:' + item.id, label: item.label, group,
                scope: offline.has(item.viewId) ? 'Local workspace' : [currentContext, isNamespacedView(item.viewId) ? scope : 'Cluster scope'].filter(Boolean).join(' / '),
                description: item.group || item.path, reason: offline.has(item.viewId) ? undefined : blocked,
                run: () => setActiveView(item.viewId) });
        }
        function utility(id: string, label: string, run: () => void, description: string) {
            choices.push({ id, label, run, group: 'Kubikles', scope: 'Application', description });
        }
        utility('copy', 'Copy Kubikles Link', requestCopyCurrent, 'Copy a link to the current view');
        utility('clipboard', 'Open Kubikles Link from Clipboard', requestOpenFromClipboard, 'Review the clipboard link and destination');
        active.filter(plugin => plugin.Panel).forEach(({ id, name }) => utility('panel:' + id, name, () => toggle(id), 'Toggle plugin panel'));
        utility('settings', 'Settings', () => openConfigEditor(), 'Application preferences');
        utility('performance', 'Performance', openPerformancePanel, 'View app performance');
        utility('debug', 'Debug', toggleDebug, 'Toggle debug logs');
        utility('report', 'Report a Bug', () => BrowserOpenURL('https://github.com/SkrobyLabs/kubikles/issues'), 'Open the Kubikles issue tracker in your browser');
        const term = query.trim().toLowerCase();
        return choices.map(command => ({ command, score: rank(command, term) })).filter(entry => entry.score >= 0)
            .sort((a,b) => b.score - a.score).map(entry => entry.command);
    }, [isOpen, query, active, currentContext, tab, destination, blocked, scope, navigation, activeView, available, offline,
        onCreateResource, setActiveView, openDiagnostic, togglePinTab, toggle, openConfigEditor, openPerformancePanel, toggleDebug]);

    const selectedIndex = Math.max(0, Math.min(index, commands.length - 1));
    const selected = commands[selectedIndex];
    useEffect(() => {
        if (!isOpen) return;
        invoking.current = document.activeElement as HTMLElement;
        setQuery('');
        setIndex(0);
        input.current?.focus();
    }, [isOpen]);
    useEffect(() => {
        list.current?.children[selectedIndex]?.scrollIntoView({ block: 'nearest' });
    }, [selectedIndex, commands.length]);

    function dismiss() {
        onClose();
        invoking.current?.focus({ preventScroll: true });
    }
    function choose(command?: Command) {
        if (!command || command.reason) return;
        command.run();
        onClose();
    }
    if (!isOpen) return null;
    return createPortal(<div className="command-backdrop" role="dialog" aria-modal="true" aria-label="Command palette"
        onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
        <div className="command-window">
            <label className="inspection-line">
                <MagnifyingGlassIcon className="h-5 w-5" />
                <input ref={input} type="text" role="combobox" aria-label="Search commands and resources" aria-controls="palette-results"
                    aria-expanded aria-autocomplete="list" aria-activedescendant={selected ? 'command-' + selectedIndex : undefined}
                    placeholder="Search resources..." autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off"
                    className="flex-1 min-w-0 text-sm bg-transparent" value={query}
                    onChange={event => { setQuery(event.target.value); setIndex(0); }}
                    onKeyDown={event => {
                        if (event.nativeEvent.isComposing) return;
                        switch (event.key) {
                            case 'ArrowDown': setIndex(Math.min(selectedIndex + 1, Math.max(0, commands.length - 1))); break;
                            case 'ArrowUp': setIndex(Math.max(0, selectedIndex - 1)); break;
                            case 'Enter': choose(selected); break;
                            case 'Escape': dismiss(); break;
                            case 'Tab': break;
                            default: return;
                        }
                        event.stopPropagation();
                        event.preventDefault();
                    }}/>
                <span>{loading ? 'Loading…' : commands.length + ' results'}</span>
            </label>
            <div className="command-body">
                <div id="palette-results" role="listbox" aria-label="Commands" ref={list}>
                    {!commands.length && <p className="p-4">No results found</p>}
                    {commands.map((item, i) => <button key={item.id} role="option" id={'command-' + i} tabIndex={-1}
                        aria-selected={i === selectedIndex} aria-disabled={!!item.reason} onMouseDown={event => event.preventDefault()}
                        onClick={() => choose(item)} onMouseMove={() => setIndex(i)}>
                        <span>{item.label}</span><small>{item.group}</small>
                    </button>)}
                </div>
                {selected && <aside aria-live="polite">
                    <b>{selected.label}</b>
                    <p>{selected.scope}</p>
                    <p>{selected.description || selected.group}</p>
                    {selected.reason && <p className="inspection-message warning">{selected.reason}</p>}
                </aside>}
            </div>
            <footer>↑ ↓ Move · Enter Open · Esc Back</footer>
        </div>
    </div>, document.body);
}
