import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    ArrowLeftIcon, ArrowsPointingInIcon, ArrowsPointingOutIcon, BookmarkIcon,
    ChevronDownIcon, ChevronUpIcon, RectangleGroupIcon, ViewColumnsIcon,
} from '@heroicons/react/24/outline';
import { useContextTabs, useK8s, useUI } from '~/context';
import { viewLabel } from '~/lib/links/kinds';
import BottomPanel from './BottomPanel';
import { defaultInspector, inspectorKey, inspectorLayout, readInspector, type InspectionMode } from './inspectorLayout';

function Tool({ name, onClick, children, pressed }: {
    name: string; onClick: () => void; children: React.ReactNode; pressed?: boolean;
}) {
    return <button type="button" title={name} aria-label={name} onClick={onClick} aria-pressed={pressed}>{children}</button>;
}

export default function InspectionWorkspace({ children }: { children: React.ReactNode }) {
    const {
        activeView, bottomTabs, activeTabId, setActiveTabId, closeTab, closeOtherTabs,
        closeTabsToRight, closeAllTabs, reorderTabs, togglePinTab, isTabStale, inspectionRequest, modal,
    } = useUI();
    const { currentContext } = useK8s();
    const { colorOf } = useContextTabs();
    const root = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const returnTo = useRef<HTMLElement | null>(null);
    const back = useRef<HTMLButtonElement>(null);
    const [pref, setPref] = useState(readInspector);
    const [mode, setMode] = useState<InspectionMode>('inspect');
    const previous = useRef({ currentContext, activeView, inspectionRequest });
    const [bounds, setBounds] = useState({ width: 0, height: 0 });
    const { layout, dock, canSide, canBelow, side, min, max, total, size } =
        inspectorLayout(bounds.width, bounds.height, pref, mode);
    const visible = bottomTabs.filter(tab => !isTabStale(tab) || tab.pinned);
    const tab = visible.find(item => item.id === activeTabId) ?? visible[0];
    const full = !!tab && layout === 'full';
    const split = !!tab && (layout === 'below' || layout === 'side');
    const minimized = layout === 'list';
    const name = viewLabel(activeView);

    useLayoutEffect(() => {
        const el = root.current!;
        const measure = () => {
            const { clientWidth: width, clientHeight: height } = el;
            setBounds(prev => prev.width === width && prev.height === height ? prev : { width, height });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        try { localStorage.setItem(inspectorKey, JSON.stringify(pref)); } catch { /* Session-only preferences. */ }
    }, [pref]);

    useLayoutEffect(() => {
        const prev = previous.current;
        previous.current = { currentContext, activeView, inspectionRequest };
        if (!tab) setMode('inspect');
        else if (prev.inspectionRequest !== inspectionRequest) {
            setMode(last => last === 'list' ? 'inspect' : last);
        } else if (prev.activeView !== activeView || prev.currentContext !== currentContext) {
            // Navigation must reveal the destination, even on a small screen.
            setMode(last => last === 'list' || dock === 'full' ? 'list' : 'inspect');
        }
    }, [activeView, currentContext, inspectionRequest, !!tab, dock]);

    const wasFull = useRef(false);
    const inspected = useRef<{ view: string; context: string } | null>(null);
    useLayoutEffect(() => {
        const focused = document.activeElement;
        const closedHere = !tab && focused === document.body && inspected.current?.view === activeView &&
            inspected.current.context === currentContext;
        inspected.current = tab ? { view: activeView, context: currentContext } : null;
        if (full && !wasFull.current && (!focused || focused === document.body || list.current?.contains(focused))) {
            back.current?.focus({ preventScroll: true });
        } else if ((!full && wasFull.current) || closedHere) {
            const el = returnTo.current;
            (el && list.current?.contains(el) ? el : list.current)?.focus({ preventScroll: true });
        }
        wasFull.current = full;
    }, [full, !!tab, activeView, currentContext]);

    useEffect(() => {
        if (!full || modal) return;
        function onKey(event: KeyboardEvent) {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
            if ((event.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable="true"],.xterm,.monaco-editor,[role="menu"]')) return;
            if (document.querySelector('[aria-modal="true"],[role="dialog"],[role="listbox"]')) return;
            event.preventDefault();
            setMode('list');
        }
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [full, modal]);

    function resize(px: number) {
        const pct = 100 * Math.max(min, Math.min(max, px)) / total;
        setPref(prev => ({ ...prev, [side ? 'side' : 'below']: pct }));
    }

    const tools = tab && <div className="inspection-tools">
        {!minimized && <>
            <Tool name={tab.pinned ? 'Unpin tab' : 'Pin tab'} pressed={!!tab.pinned} onClick={() => togglePinTab(tab.id)}>
                <BookmarkIcon />
            </Tool>
            {dock === 'full' && canBelow && <Tool name="Dock below list" onClick={() => {
                setPref({ ...pref, dock: 'below' });
                setMode('inspect');
            }}>
                <ViewColumnsIcon className="rotate-90" />
            </Tool>}
            {canSide && canBelow && !full && <Tool name={side ? 'Dock below list' : 'Dock beside list'}
                onClick={() => setPref({ ...pref, dock: side ? 'below' : 'side' })}>
                <ViewColumnsIcon className={side ? 'rotate-90' : ''} />
            </Tool>}
            {dock !== 'full' && <Tool name={full ? 'Restore split view' : 'Expand inspector'}
                onClick={() => setMode(full ? 'inspect' : 'full')}>
                {full ? <ArrowsPointingInIcon /> : <ArrowsPointingOutIcon />}
            </Tool>}
            {pref.dock !== 'auto' && !full && <Tool name="Use automatic layout" onClick={() => setPref({ ...pref, dock: 'auto' })}>
                <RectangleGroupIcon />
            </Tool>}
        </>}
        {!full && <Tool name={minimized ? 'Open inspector' : 'Minimize inspector'} onClick={() => setMode(minimized ? 'inspect' : 'list')}>
            {minimized ? <ChevronUpIcon /> : <ChevronDownIcon />}
        </Tool>}
    </div>;

    return (
        <div ref={root} className="inspection-workspace" data-layout={tab ? layout : 'empty'}
            style={{ '--pane': `${size}px` } as React.CSSProperties}>
            <div ref={list} className="inspection-list" tabIndex={-1}
                onFocusCapture={event => { returnTo.current = event.target; }}
                aria-hidden={full || undefined}>
                {children}
            </div>
            {split && <div className="inspection-divider" role="separator" aria-label="Resize inspector" tabIndex={0}
                aria-orientation={side ? 'vertical' : 'horizontal'}
                aria-valuemin={min} aria-valuemax={max} aria-valuenow={size} aria-valuetext={`${size} pixels`}
                title="Drag or use arrow keys to resize. Double-click to reset."
                onDoubleClick={() => setPref({ ...pref, [dock]: defaultInspector[side ? 'side' : 'below'] })}
                onPointerDown={e => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={e => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                    const rect = root.current!.getBoundingClientRect();
                    resize((side ? (rect.right - e.clientX) * bounds.width / rect.width
                        : (rect.bottom - e.clientY) * bounds.height / rect.height) - 3);
                }}
                onKeyDown={e => {
                    if (e.key === (side ? 'ArrowLeft' : 'ArrowUp')) resize(size + 32);
                    else if (e.key === (side ? 'ArrowRight' : 'ArrowDown')) resize(size - 32);
                    else if (e.key === 'Home') resize(min);
                    else if (e.key === 'End') resize(max);
                    else return;
                    e.preventDefault();
                }}/>}
            {bottomTabs.length > 0 && <section className="inspection-detail" aria-label="Inspector" hidden={!tab}>
                {full && <div className="inspection-return">
                    <button type="button" ref={back} onClick={() => setMode('list')}>
                        <ArrowLeftIcon className="w-4 h-4" /> <span className="truncate">Back to {name}</span>
                    </button>
                    <span className="truncate">{tab?.context || currentContext}</span>
                    {tab?.resourceMeta?.namespace && <span className="truncate">{tab.resourceMeta.namespace}</span>}
                </div>}
                <BottomPanel tabs={bottomTabs} activeTabId={activeTabId}
                    onTabChange={id => {
                        setActiveTabId(id);
                        if (minimized) setMode('inspect');
                    }}
                    onTabClose={closeTab} onCloseOthers={closeOtherTabs} onCloseToRight={closeTabsToRight}
                    onCloseAll={closeAllTabs} onReorder={reorderTabs} onTogglePin={togglePinTab}
                    isTabStale={isTabStale} contextColorOf={colorOf} minimized={minimized}
                    tools={tools} height="100%" />
            </section>}
        </div>
    );
}
