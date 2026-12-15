import React from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { useContextTabs } from '~/context';
import { viewLabel } from '~/lib/links/kinds';
import { contextColor } from '~/utils/contextTabs';

/** One tab per open context. Hidden with a single context, so the interface looks as without tabs. */
export default function ContextTabStrip() {
    const { tabs, activeTabId, isMulti, activateTab, closeTab } = useContextTabs();
    if (!isMulti) return null;

    return (
        <div className="flex items-stretch bg-background border-b border-border overflow-x-auto shrink-0" role="tablist" aria-label="Context tabs">
            {tabs.map(tab => {
                const color = contextColor(tab.context);
                const active = tab.id === activeTabId;
                return (
                    <div
                        key={tab.id}
                        role="tab"
                        tabIndex={0}
                        aria-selected={active}
                        title={`${tab.context} — ${viewLabel(tab.view)}`}
                        onClick={() => activateTab(tab.id)}
                        onKeyDown={(e) => {
                            if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                            e.preventDefault();
                            activateTab(tab.id);
                        }}
                        onAuxClick={(e) => {
                            if (e.button !== 1) return;
                            e.preventDefault();
                            closeTab(tab.id);
                        }}
                        className={`group flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer border-r border-border min-w-[140px] max-w-[280px] select-none transition-colors ${
                            active ? 'bg-surface text-text' : 'text-gray-400 hover:text-text hover:bg-surface'
                        }`}
                        style={{ boxShadow: `inset 0 ${active ? -3 : -2}px 0 ${color}` }}
                    >
                        <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} aria-hidden="true" />
                        <span className="flex flex-col min-w-0 flex-1 leading-tight">
                            <span className={`truncate ${active ? 'font-medium' : ''}`}>{tab.context}</span>
                            <span className="truncate text-[10px] text-gray-500">{viewLabel(tab.view)}</span>
                        </span>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                closeTab(tab.id);
                            }}
                            className="p-0.5 rounded shrink-0 text-gray-500 hover:text-text hover:bg-white/10"
                            aria-label={`Close ${tab.context}`}
                            title="Close context tab"
                        >
                            <XMarkIcon className="h-3.5 w-3.5" />
                        </button>
                    </div>
                );
            })}
        </div>
    );
}
