import React, { useEffect, useId, useRef, useState } from 'react';
import {
    BugAntIcon, ChartBarIcon, Cog6ToothIcon, EllipsisHorizontalIcon, InformationCircleIcon,
} from '@heroicons/react/24/outline';
import { PluginFooter } from '~/plugins/PluginHost';

interface SidebarFooterProps {
    version: string;
    copyVersion: () => void;
    openSettings: () => void;
    openPerformance: () => void;
    openDebug?: () => void;
}

export default function SidebarFooter({
    version, copyVersion, openSettings, openPerformance, openDebug,
}: SidebarFooterProps) {
    const [open, setOpen] = useState(false);
    const menuId = useId();
    const container = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const startAtEnd = useRef(false);
    const actions = [
        { label: 'Settings', icon: Cog6ToothIcon, run: openSettings },
        { label: 'Performance', icon: ChartBarIcon, run: openPerformance },
        ...(openDebug ? [{ label: 'Debug', icon: BugAntIcon, run: openDebug }] : []),
        { label: 'About', icon: InformationCircleIcon, run: copyVersion, detail: `Copy version ${version}` },
    ];

    useEffect(() => {
        if (!open) return;
        const items = menu.current?.querySelectorAll('button');
        items?.[startAtEnd.current ? items.length - 1 : 0]?.focus();
        const dismiss = (event: Event) => {
            if (!container.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('pointerdown', dismiss, true);
        document.addEventListener('focusin', dismiss);
        return () => {
            document.removeEventListener('pointerdown', dismiss, true);
            document.removeEventListener('focusin', dismiss);
        };
    }, [open]);

    const closeMenu = () => {
        setOpen(false);
        trigger.current?.focus();
    };

    return (
        <div className="flex shrink-0 items-center justify-between gap-1 border-t border-border px-2 py-1.5 [&>button]:whitespace-nowrap">
            <div ref={container} className="relative">
                <button ref={trigger} type="button" aria-label="More" title="More"
                    aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
                    className="flex h-7 w-7 items-center justify-center rounded text-gray-400 hover:bg-surface-hover hover:text-text focus-visible:outline-primary aria-expanded:bg-surface-hover aria-expanded:text-text"
                    onClick={() => { startAtEnd.current = false; setOpen(value => !value); }}
                    onKeyDown={event => {
                        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                        event.preventDefault();
                        startAtEnd.current = event.key === 'ArrowUp';
                        setOpen(true);
                    }}>
                    <EllipsisHorizontalIcon className="h-5 w-5" />
                </button>
                {open && (
                    <div ref={menu} id={menuId} role="menu" aria-label="More"
                        className="absolute bottom-full left-0 z-50 mb-2 max-h-[calc(100vh-4rem)] w-52 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-xl"
                        onKeyDown={event => {
                            if (event.key === 'Escape' || event.key === 'Tab') {
                                if (event.key === 'Escape') event.preventDefault();
                                event.stopPropagation();
                                closeMenu();
                                return;
                            }
                            const items = Array.from(event.currentTarget.querySelectorAll('button'));
                            const index = items.indexOf(document.activeElement as HTMLButtonElement);
                            let next: number;
                            if (event.key === 'ArrowDown') next = (index + 1) % items.length;
                            else if (event.key === 'ArrowUp') next = (index + items.length - 1) % items.length;
                            else if (event.key === 'Home') next = 0;
                            else if (event.key === 'End') next = items.length - 1;
                            else return;
                            event.preventDefault();
                            items[next]?.focus();
                        }}>
                        {actions.map(({ label, icon: Icon, run, detail }) => (
                            <button key={label} type="button" role="menuitem" tabIndex={-1} title={detail}
                                className="flex w-full items-center gap-2.5 rounded px-2.5 py-2 text-left text-sm text-text hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-primary"
                                onClick={() => { closeMenu(); run(); }}>
                                <Icon className="h-4 w-4 shrink-0 text-gray-400" />
                                <span className="min-w-0">{label}
                                    {detail && <span className="mt-0.5 block break-words text-xs text-gray-400">{detail}</span>}
                                </span>
                            </button>
                        ))}
                    </div>
                )}
            </div>
            {openDebug && <button type="button" className="flex h-7 w-7 items-center justify-center rounded text-text-muted hover:bg-surface-hover"
                aria-label="Open debug logs" title="Open debug logs" onClick={openDebug}><BugAntIcon className="h-4 w-4"/></button>}
            <PluginFooter />
        </div>
    );
}
