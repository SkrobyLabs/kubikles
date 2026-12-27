import React, { useMemo, useState } from 'react';
import { ListEvents } from 'wailsjs/go/app/App';
import { useK8s } from '~/context';
import { PinObservation, useEvidence, utcTime } from '~/components/layout/Evidence';
import { eventBounds, eventCount, eventGroups, eventsFor, involved } from './events';
import { ObjectLink } from './ObjectLink';
import { PodLogLink } from './PodLogLink';
import { ReadNotice, useRelated } from './related';

export function EventBounds({ event }: { event: any }) {
    const { currentContext } = useK8s();
    const { reference, mark } = useEvidence();
    const target = involved(event);
    const { first, last } = eventBounds(event);
    const container = target.field.match(/(?:containers|initContainers|ephemeralContainers)\{([^}]+)\}/)?.[1];
    const times = [['First', first], ['Last', last]] as const;
    if (!first && !last) return <p className="inspection-message">Event times unavailable. Recorded at {event.metadata?.creationTimestamp || 'unknown'}.</p>;
    return <div className="event-bounds">{times.map(([label, at]) => {
        if (!at) return <span className="inspection-message" key={label}>{label} occurrence unknown</span>;
        if (first === last && label === 'Last') return null;
        const value = { ...target, container, context: currentContext, at, source: `Event · ${label.toLowerCase()}`,
            text: [event.reason, event.message || event.note].filter(Boolean).join(' · ') };
        const selected = reference?.context === currentContext && reference?.at === at;
        return <div key={label}>
            <time dateTime={new Date(at).toISOString()}>{first === last ? 'Reported' : label} · {utcTime(at)}</time>
            <button className="workspace-control" aria-pressed={selected} onClick={() => mark(selected ? null : value)}>
                {selected ? 'Clear marker' : first === last ? 'Mark time' : 'Mark ' + label.toLowerCase()}
            </button>
            <PinObservation value={value} label="Pin event" />
            {target.kind === 'Pod' && <PodLogLink {...target} container={container} at={at} />}
        </div>;
    })}</div>;
}

export function EventEntries({ events, empty = 'No matching events in the returned history.' }: { events: any[]; empty?: string }) {
    const [limit, setLimit] = useState(10);
    const ordered = useMemo(() => [...events].sort((a, b) => (eventBounds(b).last || 0) - (eventBounds(a).last || 0)), [events]);
    if (ordered.length === 0) return <p className="inspection-message">{empty}</p>;
    return <>{ordered.slice(0, limit).map(event => <article className="event-entry" key={event.metadata?.uid || event.metadata?.name}>
        <div className="inspection-line">
            <strong className={event.type === 'Warning' ? 'inspection-warning' : ''}>{event.type}</strong>
            <ObjectLink kind="Event" item={event}>{event.reason || event.metadata?.name}</ObjectLink>
            <span>× {eventCount(event)}</span>
            <span>{event.source?.component || event.reportingController}</span>
        </div>
        <p>{event.message || event.note}</p>
        <EventBounds event={event} />
    </article>)}
    {ordered.length > limit && <button className="inspection-link mt-2" onClick={() => setLimit(n => n + 20)}>More events</button>}</>;
}

export function RelatedEvents({ kind, item, initiallyOpen = false }: { kind: string; item: any; initiallyOpen?: boolean }) {
    const [open, setOpen] = useState(initiallyOpen);
    const meta = item.metadata || {};
    const collection = useRelated<any[]>(`events/${kind}/${meta.namespace}/${meta.uid || meta.name}`, open && !!meta.name,
        async () => eventsFor((await ListEvents('', meta.namespace || '')) || [], kind, item));
    return <details className="mt-2" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="inspection-summary">Related events{collection.value && ` · ${collection.value.length}`}</summary>
        <ReadNotice state={collection} resource="events" />
        {collection.value && <EventEntries events={collection.value} />}
    </details>;
}

export function EventTrail({ namespaces, read }: { namespaces: string[]; read: () => Promise<any[]> }) {
    const [term, setTerm] = useState('');
    const [warnings, setWarnings] = useState(false);
    const [limit, setLimit] = useState(40);
    const collection = useRelated<any[]>(JSON.stringify(namespaces), true, read);
    const groups = useMemo(() => eventGroups((collection.value || []).filter(event => {
        const target = involved(event);
        return (!warnings || event.type === 'Warning') && [target.kind, target.name, target.namespace, event.reason, event.message]
            .join(' ').toLowerCase().includes(term.trim().toLowerCase());
    })), [collection.value, term, warnings]);
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Objects · {groups.length}</h3>
            <input type="search" className="workspace-filter" aria-label="Filter event groups" placeholder="Object, reason or message…"
                value={term} onChange={e => setTerm(e.target.value)} />
            <button className="workspace-control" aria-pressed={warnings} onClick={() => setWarnings(!warnings)}>Warnings</button>
        </div>
        <p className="inspection-message">Grouped by affected object and UID. Occurrences include repeats reported by Kubernetes.</p>
        <ReadNotice state={collection} resource="events" />
        {collection.value && !groups.length && <p className="inspection-message">No matching events.</p>}
        {groups.slice(0, limit).map(group => <details className="event-group" key={group.id}>
            <summary className="inspection-summary">
                <span>{group.target.kind} · {group.target.namespace && group.target.namespace + ' / '}{group.target.name}</span>
                <span>{group.count} {group.count === 1 ? 'occurrence' : 'occurrences'}</span>
                {group.warnings > 0 && <span className="inspection-warning">{group.warnings} warning{group.warnings !== 1 && 's'}</span>}
            </summary>
            <p className="inspection-message"><ObjectLink {...group.target} /> · {group.target.uid || 'Object UID unknown'}</p>
            <EventEntries events={group.events} />
        </details>)}
        {groups.length > limit && <button className="inspection-link" onClick={() => setLimit(n => n + 40)}>More objects</button>}
    </section>;
}
