import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { CheckIcon, ChevronDownIcon } from '@heroicons/react/20/solid';
import ProviderStatusDot from '../ProviderStatusDot';
import { accessModeLabel, groupProvidersByVendor, vendorLabel, type AIProviderInfo } from './aiProviderUtils';

interface Props {
    label: string;
    selected: string;
    providers: AIProviderInfo[];
    loading: boolean;
    onSelect: (id: string) => void;
}

const name = (item: AIProviderInfo) => `${vendorLabel(item.vendor)} · ${accessModeLabel(item.accessMode)}`;
const status = (item: AIProviderInfo) => item.available ? 'Configured' : 'Setup needed';

export default function AIProviderPicker({ label, providers, selected, loading, onSelect }: Props) {
    const groups = useMemo(() => groupProvidersByVendor(providers), [providers]);
    const options = useMemo(() => groups.flatMap(group => group.providers), [groups]);
    const current = options.find(p => p.id === selected);
    const id = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const [active, setActive] = useState<string | null>(null);
    const open = active !== null && options.length > 0;
    const highlighted = options.find(p => p.id === active) ?? current ?? options[0];
    const match = useRef({ text: '', at: 0 });

    function choose(provider: AIProviderInfo) {
        onSelect(provider.id);
        setActive(null);
    }

    function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
        if (event.metaKey || event.ctrlKey || !options.length) return;
        const index = options.indexOf(highlighted);
        switch (event.key) {
            case 'Escape':
                if (!open) return;
                setActive(null);
                break;
            case 'Enter':
            case ' ':
                if (open) choose(highlighted);
                else setActive(highlighted.id);
                break;
            case 'ArrowDown':
            case 'ArrowUp': {
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setActive(open ? options[(index + step + options.length) % options.length].id : highlighted.id);
                break;
            }
            case 'Home': setActive(options[0].id); break;
            case 'End': setActive(options[options.length - 1].id); break;
            default: {
                if (event.key.length !== 1 || event.altKey) return;
                const now = Date.now();
                const text = (open && now - match.current.at < 600 ? match.current.text : '') + event.key.toLowerCase();
                match.current = { text, at: now };
                const found = options.find(option => name(option).toLowerCase().startsWith(text));
                if (found) setActive(found.id);
            }
        }
        event.preventDefault();
        event.stopPropagation();
    }

    return <div className="provider-picker" data-escape-scope={open || undefined}>
        <label htmlFor={id}>{label}</label>
        <div className="relative">
            <button type="button" ref={trigger} id={id} className="workspace-control provider-trigger" role="combobox"
                aria-label="AI provider" aria-haspopup="listbox" aria-expanded={open}
                aria-controls={open ? id + '-options' : undefined}
                aria-describedby={current ? id + '-value' : undefined}
                aria-activedescendant={open ? id + '-' + highlighted.id : undefined}
                disabled={!options.length} onBlur={() => setActive(null)} onKeyDown={handleKey}
                onClick={() => setActive(open ? null : highlighted.id)}>
                {current ? <>
                    <ProviderStatusDot available={current.available} />
                    <span id={id + '-value'}>{name(current)}<span className="sr-only"> · {status(current)}</span></span>
                </> : <span>{loading ? 'Checking providers…' : 'No providers available'}</span>}
                <ChevronDownIcon className="ml-auto h-4 w-4 shrink-0" />
            </button>
            {open && <ProviderOptions id={id} active={highlighted.id} trigger={trigger}>
                {groups.map(group => <div role="group" aria-label={vendorLabel(group.vendor)} key={group.vendor}>
                    <div className="provider-vendor">{vendorLabel(group.vendor)}</div>
                    {group.providers.map(item => (
                        <div key={item.id} role="option" id={id + '-' + item.id} aria-selected={item.id === selected}
                            aria-label={`${name(item)} · ${status(item)}`} data-highlighted={highlighted === item}
                            onClick={() => choose(item)}>
                            <ProviderStatusDot available={item.available} />
                            <span>{accessModeLabel(item.accessMode)}</span>
                            <small>{status(item)}</small>
                            {item.id === selected && <CheckIcon className="h-4 w-4" />}
                        </div>
                    ))}
                </div>)}
            </ProviderOptions>}
        </div>
    </div>;
}

function ProviderOptions({ id, active, trigger, children }: {
    id: string;
    active: string;
    trigger: RefObject<HTMLButtonElement>;
    children: ReactNode;
}) {
    const popup = useRef<HTMLDivElement>(null);
    // Keep the menu in the Settings dialog's top layer and within its scroll area.
    useLayoutEffect(() => {
        const button = trigger.current!;
        const menu = popup.current!;
        const area = button.closest('.preference-content');
        const place = () => {
            const bounds = area?.getBoundingClientRect();
            const box = button.getBoundingClientRect();
            const zoom = Number(document.body.style.zoom) || 1;
            const below = ((bounds?.bottom ?? window.innerHeight) - box.bottom) / zoom;
            const above = (box.top - (bounds?.top ?? 0)) / zoom;
            const flip = below < 280 && above > below;
            menu.dataset.above = String(flip);
            menu.style.maxHeight = `${Math.min(480, Math.max(88, (flip ? above : below) - 10))}px`;
        };
        button.focus({ preventScroll: true });
        place();
        const resize = new ResizeObserver(place);
        resize.observe(button);
        if (area) resize.observe(area);
        return () => resize.disconnect();
    }, [trigger]);

    useLayoutEffect(() => {
        popup.current?.querySelector('[data-highlighted=true]')?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    return <div className="provider-options" ref={popup} role="listbox" aria-label="Providers" id={id + '-options'}
        onMouseDown={event => event.preventDefault()}>
        {children}
    </div>;
}
