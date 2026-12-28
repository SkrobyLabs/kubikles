import { useEffect, useRef } from 'react';
import type { Preference, Settings } from './preferences';

interface Props {
    schema: Settings;
    activeSection: string;
    onSectionChange: (section: string) => void;
    searchResults: Record<string, string[]> | null;
    changes: Preference[];
}

export default function ConfigSidebar({ schema, activeSection, onSectionChange, searchResults, changes }: Props) {
    const keys = ['app', 'kubernetes', 'metrics', 'logs', 'ui', 'sidebar', 'performance', 'debug', 'plugins', 'ai'];
    const sections = [...new Set([...keys, ...Object.keys(schema)])].filter(key => schema[key] && (!searchResults || searchResults[key]));
    const active = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const button = active.current;
        if (!button?.parentElement) return;
        // Keep the current section in view when the rail becomes a horizontal tab strip.
        const observer = new ResizeObserver(() => button.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
        observer.observe(button.parentElement);
        return () => observer.disconnect();
    }, [activeSection]);
    return <nav className="preference-nav" aria-label="Settings sections">
        {!sections.length && <p>No matches</p>}
        {sections.map(section => {
            const selected = section === activeSection;
            const matches = searchResults?.[section];
            const count = matches && !matches.includes('*') ? matches.length : 0;
            const changed = changes.filter(row => (row.path.startsWith('ui.sidebar.') ? 'sidebar' : row.section) === section).length;
            return <button key={section} aria-current={selected ? 'page' : undefined}
                ref={selected ? active : null} onClick={() => onSectionChange(section)}>
                <span>{schema[section]._meta?.label || section}</span>
                {count > 0 ? <span>({count})</span> : changed > 0 && <i title={`${changed} modified`}/>}
            </button>;
        })}
    </nav>;
}
