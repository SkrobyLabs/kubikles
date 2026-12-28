import { useRef, useState } from 'react';
import { Bars3Icon, FunnelIcon, MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';

export function NavigationToggle({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
    return <button type="button" className="strip-button nav-toggle no-drag" aria-label="Toggle navigation"
        title="Toggle navigation" aria-expanded={expanded} aria-controls="workspace-navigation"
        onClick={event => {
            toggle();
            // The button moves between the brand and the context strip.
            if (!event.detail) requestAnimationFrame(() => {
                document.querySelector<HTMLButtonElement>(`.nav-toggle[aria-expanded="${!expanded}"]`)?.focus();
            });
        }}>
        <Bars3Icon />
    </button>;
}

interface JumpProps {
    shortcut: string;
    openPalette: () => void;
    filter: string;
    onFilter: (value: string) => void;
}

export function WorkspaceJump({ shortcut, openPalette, filter, onFilter }: JumpProps) {
    const [filtering, setFiltering] = useState(false);
    const toggle = useRef<HTMLButtonElement>(null);
    const clear = () => {
        onFilter('');
        setFiltering(false);
        requestAnimationFrame(() => toggle.current?.focus());
    };

    return <div className="workspace-jump">
        {filtering ? <>
            <FunnelIcon aria-hidden="true" />
            <input autoFocus type="search" value={filter} aria-label="Search menu" placeholder="Search menu…"
                autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
                onChange={event => onFilter(event.target.value)}
                onKeyDown={event => {
                    if (event.key !== 'Escape') return;
                    event.preventDefault();
                    event.stopPropagation();
                    clear();
                }} />
            <button type="button" aria-label="Clear menu search" title="Clear menu search" onClick={clear}>
                <XMarkIcon />
            </button>
        </> : <>
            <button type="button" className="workspace-jump-action" aria-label="Jump to commands and resources"
                aria-keyshortcuts="Meta+K Control+K" aria-haspopup="dialog" onClick={openPalette}>
                <MagnifyingGlassIcon />
                <span>Jump to…</span>
                <kbd>{shortcut}</kbd>
            </button>
            <button ref={toggle} type="button" aria-label="Filter menu" title="Filter menu"
                onClick={() => setFiltering(true)}>
                <FunnelIcon />
            </button>
        </>}
    </div>;
}
