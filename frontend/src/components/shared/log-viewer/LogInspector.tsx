import React, { useEffect, useRef, useState } from 'react';
import { ClipboardIcon, FunnelIcon, MinusIcon, PlusIcon, XMarkIcon } from '@heroicons/react/20/solid';
import { writeClipboardLater } from '~/lib/links/clipboard';
import { canAddColumn, fieldLabel } from './logLayout';
import { highlighted } from './LogRow';
import { matchesText } from './structuredLogs';
import type { LogDisplay } from './useLogDisplay';

const action = 'p-1 rounded text-gray-400 hover:text-text hover:bg-surface-hover disabled:opacity-30';

export const LogInspector = React.memo(function LogInspector({ display, regex }: { display: LogDisplay; regex?: RegExp | null }) {
    const { selected } = display;
    if (!selected) return null;
    return <EntryDetails key={`${selected.id}-${selected.original}`} display={display} regex={regex} />;
});

function EntryDetails({ display, regex }: { display: LogDisplay; regex?: RegExp | null }) {
    const { entry, original } = display.selected!;
    const [raw, setRaw] = useState(original);
    const [feedback, setFeedback] = useState('');
    const body = useRef<HTMLDivElement>(null);
    const { fields, aliases, payload, limited, composite, prefix } = display.view.read(entry);
    const canAdd = canAddColumn(display.layout);

    const copy = async (text: string) => {
        try {
            await writeClipboardLater(Promise.resolve(text));
            setFeedback('Copied');
        } catch {
            setFeedback('Copy failed');
        }
    };
    useEffect(() => {
        if (!feedback) return;
        const timer = setTimeout(() => setFeedback(''), 2000);
        return () => clearTimeout(timer);
    }, [feedback]);

    // A hit may be thousands of characters into a clipped message. Scroll only the inspector.
    useEffect(() => {
        const el = body.current;
        if (!el) return;
        const hit = el.querySelector('mark');
        el.scrollTop = hit ? el.scrollTop + hit.getBoundingClientRect().top - el.getBoundingClientRect().top - 24 : 0;
    }, [raw, regex]);

    const priority = (key: string) => {
        if (regex && (matchesText(regex, fields.get(key)!) || matchesText(regex, key))) return 0;
        if (key === '@message') return 1;
        if (/exception|error|stacktrace/i.test(key)) return 2;
        return 3;
    };
    const keys = [...fields.keys()].sort((a, b) => priority(a) - priority(b));
    return (
        <section aria-label="Log entry" className="log-details flex flex-col shrink-0 border-t border-border bg-surface text-xs"
            onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); display.close(); } }}>
            <div className="flex items-center gap-2 px-3 py-1 border-b border-border">
                {['Details', 'Original'].map((label, index) => (
                    <button type="button" key={label} aria-pressed={raw === !!index} onClick={() => setRaw(!!index)}
                        className={`py-1 px-2 rounded ${raw === !!index ? 'bg-primary/20 text-text' : 'text-gray-400 hover:text-text'}`}>
                        {label}
                    </button>
                ))}
                <span role="status" className="ml-auto text-gray-400 truncate">{feedback}</span>
                <button type="button" className="flex items-center gap-1 text-text shrink-0 rounded p-1 hover:bg-surface-hover"
                    title="Copy the unmodified application payload" onClick={() => copy(payload)}>
                    <ClipboardIcon className="h-4 w-4" />Copy original
                </button>
                <button type="button" className={action} aria-label="Close log entry" onClick={display.close}>
                    <XMarkIcon className="w-4 h-4" />
                </button>
            </div>
            <div ref={body} className="min-h-0 overflow-auto px-3 py-2" data-selectable-region tabIndex={-1}>
                {raw ? <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {prefix && <span className="text-gray-400 select-none">{highlighted(prefix, regex)}</span>}
                    {highlighted(payload, regex)}
                </pre> : (
                    <>
                        {limited && <p className="text-amber-400 mb-2">Field extraction was limited. Original contains the complete payload.</p>}
                        <dl className="divide-y divide-border">
                            {keys.map(key => {
                                const label = fieldLabel(key);
                                const value = fields.get(key)!;
                                const alias = aliases.get(key);
                                const visible = display.view.columns.some(c => c.key === key);
                                const change = visible ? 'Hide' : 'Show';
                                const Icon = visible ? MinusIcon : PlusIcon;
                                return (
                                    <div key={key} className="flex flex-wrap items-start gap-x-3 py-1">
                                        <dt className="flex gap-1 items-start w-52 max-w-full">
                                            <button type="button" className={action} onClick={() => copy(value)}
                                                title={`Copy ${label}`} aria-label={`Copy ${label}`}>
                                                <ClipboardIcon className="w-3.5 h-3.5" />
                                            </button>
                                            <button type="button" className={action} title="Filter to this value"
                                                aria-label={`Filter to ${label} value`} onClick={() => display.filterBy({ key, value })}>
                                                <FunnelIcon className="w-3.5 h-3.5" />
                                            </button>
                                            <button type="button" className={action} title={`${change} ${label} column`}
                                                aria-label={`${change} ${label} column`} onClick={() => display.toggleColumn(key, true)}
                                                disabled={key === '@message' || (!visible && composite?.has(key)) ||
                                                    (!canAdd && !display.layout.columns.some(c => c.key === key))}>
                                                <Icon className="w-3.5 h-3.5" />
                                            </button>
                                            <span className="pt-0.5 text-gray-400 [overflow-wrap:anywhere] min-w-0">
                                                {highlighted(label, regex)}
                                                {alias && alias.toLowerCase() !== label.toLowerCase() && ` (${alias})`}
                                            </span>
                                        </dt>
                                        <dd className="font-mono pt-0.5 flex-1 min-w-[min(100%,160px)]" data-field={key}>
                                            {highlighted(value || '""', regex)}
                                        </dd>
                                    </div>
                                );
                            })}
                        </dl>
                    </>
                )}
            </div>
        </section>
    );
}
