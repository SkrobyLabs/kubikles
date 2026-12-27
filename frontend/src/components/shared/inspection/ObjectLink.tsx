import React, { lazy, Suspense } from 'react';
import { useK8s, useUI } from '~/context';
import { readNamed, type Reference } from './readNamed';
import { ReadNotice, useRelated } from './related';
import './details.css';

// Keep relationship navigation inside the current workspace. Exact names,
// namespaces and (where known) UIDs avoid guessing from the first search hit.
const details = import.meta.glob<{ default: React.ComponentType<any> }>('../*Details.tsx');
const components = new Map<string, React.LazyExoticComponent<React.ComponentType<any>>>();
const aliases: Record<string, [string, string]> = {
    HorizontalPodAutoscaler: ['HPA', 'hpa'], PodDisruptionBudget: ['PDB', 'pdb'],
    PersistentVolumeClaim: ['PVC', 'pvc'], PersistentVolume: ['PV', 'pv'],
    CSINode: ['CSINode', 'csiNode'], CSIDriver: ['CSIDriver', 'csiDriver'],
    MutatingWebhookConfiguration: ['MutatingWebhook', 'webhook'],
    ValidatingWebhookConfiguration: ['ValidatingWebhook', 'webhook'],
};

function componentFor(kind: string) {
    if (kind === 'CustomResource' || !/^[A-Z][A-Za-z0-9]+$/.test(kind)) return { prop: '', Component: undefined };
    const [file, prop] = aliases[kind] || [kind, kind.charAt(0).toLowerCase() + kind.slice(1)];
    const loader = details[`../${file}Details.tsx`];
    if (loader && !components.has(file)) components.set(file, lazy(loader));
    return { prop, Component: components.get(file) };
}

function LinkedDetails({ target, item, context }: { target: Reference; item?: any; context: string }) {
    const { currentContext } = useK8s();
    const { Component, prop } = componentFor(target.kind);
    const result = useRelated(JSON.stringify(target), !item && currentContext === context, () => readNamed(target));
    if (currentContext !== context) return <p className="inspection-message p-4">Return to {context} to inspect this object.</p>;
    const resource = item || result.value;
    if (!resource || !Component) return <div className="p-4"><ReadNotice state={result} resource={target.kind + ' ' + target.name} /></div>;
    return <Suspense fallback={<p className="inspection-message p-4">Opening {target.kind}…</p>}>
        <Component {...{ [prop]: resource }} tabContext={context} />
    </Suspense>;
}

export function ObjectLink({ kind, name, namespace, uid, item, children, title }: Partial<Reference> & {
    kind: string; item?: any; children?: React.ReactNode; title?: string;
}) {
    const { currentContext } = useK8s();
    const { openTab } = useUI();
    const target: Reference = { kind, name: name || item?.metadata?.name,
        namespace: namespace || item?.metadata?.namespace, uid: uid || item?.metadata?.uid };
    const label = children ?? target.name;
    if (!target.name || !componentFor(kind).Component) return <span>{label || '—'}</span>;
    const key = [currentContext, kind, target.namespace, target.name, target.uid].join('/');
    return <button type="button" className="inspection-link" title={title || `Inspect ${kind} ${target.name}${target.namespace ? ' in ' + target.namespace : ''}`}
        onClick={() => openTab({
            id: 'related/' + key, context: currentContext, title: target.name, resourceMeta: target,
            content: <LinkedDetails target={target} item={item} context={currentContext} />,
        })}>{label}</button>;
}

// The content is evaluated only when the inspector is opened, so a long
// list does not trigger extra reads per visible row.
export function InspectionAction({ title, children, scope = '', label }: {
    title: string; children: React.ReactNode; scope?: string; label?: string;
}) {
    const { currentContext } = useK8s();
    const { openTab } = useUI();
    return <button className="workspace-control" type="button" onClick={() => openTab({
        id: ['inspect', currentContext, title, scope].join('/'), context: currentContext, title,
        content: <InspectionPanel title={title} context={currentContext} scope={scope}>{children}</InspectionPanel>,
    })}>{label || title}</button>;
}

export function InspectionPanel({ title, context, scope, children }: {
    title: string; context: string; scope: string; children: React.ReactNode;
}) {
    const { currentContext } = useK8s();
    const [version, refresh] = React.useReducer(n => n + 1, 0);
    if (currentContext !== context) return <p className="inspection-message p-4">Return to {context} to inspect these results.</p>;
    return <div className="object-details flex h-full flex-col bg-background">
        <header className="object-heading">
            <div className="object-heading-content">
                <h2 className="object-title">{title}<span className="object-subtitle">{context}{scope && ' · ' + scope}</span></h2>
                <button type="button" className="workspace-control" onClick={refresh}>Refresh</button>
            </div>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4" key={version}>{children}</div>
    </div>;
}
