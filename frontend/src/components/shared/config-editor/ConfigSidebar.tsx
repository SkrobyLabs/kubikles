import React from 'react';

export default function ConfigSidebar({ schema, activeSection, onSectionChange, searchResults }: any) {
    const allSections = Object.keys(schema).sort();

    // Filter sections if search is active
    const sections = searchResults
        ? allSections.filter((s: any) => searchResults[s])
        : allSections;

    if (sections.length === 0) {
        return (
            <nav className="w-36 sm:w-48 shrink-0 border-r border-border p-3 overflow-y-auto">
                <p className="text-sm text-text-muted px-3 py-2">No matches</p>
            </nav>
        );
    }

    return (
        <nav className="w-36 sm:w-48 shrink-0 border-r border-border p-3 overflow-y-auto space-y-1">
            {sections.map((section) => {
                const meta = schema[section]?._meta;
                const isActive = section === activeSection;
                const matches = searchResults?.[section];
                const matchCount = matches && !matches.includes('*') && matches.length;

                return (
                    <button
                        key={section}
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => onSectionChange(section)}
                        className={`w-full text-left px-3 py-2 rounded text-sm transition-colors ${
                            isActive
                                ? 'bg-primary/10 text-primary font-medium'
                                : 'text-text-muted hover:text-text hover:bg-surface'
                        }`}
                    >
                        <span>{meta?.label || section}</span>
                        {matchCount && (
                            <span className="ml-2 text-xs text-primary">({matchCount})</span>
                        )}
                    </button>
                );
            })}
        </nav>
    );
}
