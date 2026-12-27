import React, { useState } from 'react';
import { ListIngressClasses, ListIngresses } from 'wailsjs/go/app/App';
import { useK8s } from '~/context';
import { isDefaultIngressClass } from '~/features/network/ingressclasses/semantics';
import { ObjectTitle, DetailRow, DetailSection, LabelsDisplay, AnnotationsDisplay } from './DetailComponents';
import { ObjectLink } from './inspection/ObjectLink';
import { ReadNotice, useRelated } from './inspection/related';
import { ingressRoutes } from './inspection/network';

export default function IngressClassDetails({ ingressClass, tabContext, onEdit }: {
    ingressClass: any; tabContext: string; onEdit?: () => void;
}) {
    const { currentContext } = useK8s();
    const [expand, setExpand] = useState(false);
    const { metadata: m, spec } = ingressClass;
    const params = spec?.parameters;
    const active = currentContext === tabContext;
    const classes = useRelated<any[]>('class-defaults', active, () => ListIngressClasses(''));
    const ingresses = useRelated<any[]>('class-routes/' + m.uid, active && expand, () => ListIngresses('', ''));
    const defaults = classes.value?.filter(isDefaultIngressClass) || [];
    const assignments = ingresses.value?.filter(i => i.spec?.ingressClassName === m.name ||
        (!i.spec?.ingressClassName && i.metadata?.annotations?.['kubernetes.io/ingress.class'] === m.name));
    return <div className="object-details flex h-full flex-col bg-background">
        <header className="object-heading">
            <div className="object-heading-content">
                <ObjectTitle kind="IngressClass" name={m.name} />
                {onEdit && <button className="workspace-control" disabled={!active} onClick={onEdit}>Edit YAML</button>}
            </div>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4">
            <section className="inspection-card">
                <div className="inspection-line"><h3>{spec?.controller}</h3>
                    {isDefaultIngressClass(ingressClass) && <span className="inspection-good">Default</span>}
                </div>
                <ReadNotice state={classes} resource="default classes" />
                {defaults.length > 1 && <p className="inspection-message warning">Competing defaults · {defaults.map(c => c.metadata.name).join(', ')}</p>}
                {params ? <>
                    <DetailRow label="Parameters">{params.apiGroup || 'core'} · {params.kind} / {params.name}</DetailRow>
                    <DetailRow label="Scope" value={params.namespace || params.scope || 'Cluster'} />
                </> : <p className="inspection-message">No parameters reference.</p>}
            </section>
            {active && <section className="inspection-card">
                <button className="inspection-link" aria-expanded={expand} onClick={() => setExpand(!expand)}>
                    {expand ? 'Hide explicit assignments' : 'Inspect explicit assignments across namespaces'}</button>
                <ReadNotice state={ingresses} resource="Ingresses across namespaces" />
                {assignments && <>
                    <p className="inspection-message">Explicit fields and legacy annotations only. Unassigned routes are excluded.</p>
                    {assignments.length ? <div className="inspection-table">
                        <table aria-label="Assigned ingresses"><thead><tr><th>Namespace / Ingress</th><th>Source</th><th>Routes</th></tr></thead>
                            <tbody>{assignments.map(i => <tr key={i.metadata.uid}>
                                <td className="wrap">{i.metadata.namespace} / <ObjectLink kind="Ingress" item={i} /></td>
                                <td>{i.spec?.ingressClassName ? 'Field' : 'Annotation'}</td>
                                <td className="wrap">{ingressRoutes(i).map(r => <div key={r.field}>{r.host}{r.path}</div>)}</td>
                            </tr>)}</tbody>
                        </table>
                    </div> : 'No visible assignments.'}
                </>}
            </section>}
            <DetailSection title="Identity">
                <DetailRow label="UID" value={m.uid} /><DetailRow label="Created" value={m.creationTimestamp} />
            </DetailSection>
            <DetailSection title="Labels"><LabelsDisplay labels={m.labels || {}} /></DetailSection>
            <DetailSection title="Annotations"><AnnotationsDisplay annotations={m.annotations || {}} /></DetailSection>
        </div>
    </div>;
}
