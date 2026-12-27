import React, { useState } from 'react';
import { GetIngressCertificateInfo, ListServices } from 'wailsjs/go/app/App';
import { useUI } from '~/context';
import { usePlugins } from '~/plugins/PluginHost';
import { matchesDNSName } from '~/plugins/CertificateMatches';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated } from './related';
import { ingressRoutes, routePort } from './network';

function TLSReference({ ingress, tls }: { ingress: any; tls: any }) {
    const { navigateWithSearch } = useUI();
    const { name, namespace, uid } = ingress.metadata;
    const enabled = usePlugins().active.some(p => p.id === 'cert-viewer');
    const [check, setCheck] = useState(false);
    const certs = useRelated<any[]>('tls/' + uid + '/' + tls.secretName, check && enabled,
        () => GetIngressCertificateInfo(namespace, name, uid, tls.secretName));
    const first = certs.value?.[0];
    const earliest = certs.value?.slice().sort((a, b) => Date.parse(a.notAfter) - Date.parse(b.notAfter))[0];
    return <div className="py-2 text-xs">
        <div className="inspection-line">
            <h3>{tls.hosts?.join(', ') || 'No host list'}</h3>
            {tls.secretName ? <>
                <button className="inspection-link" title="Find TLS Secret"
                    onClick={() => navigateWithSearch('secrets', `name:"${tls.secretName}" namespace:"${namespace}"`)}>{tls.secretName}</button>
                {enabled && <button className="workspace-control" title="Read the linked Secret and inspect tls.crt on the backend"
                    disabled={certs.loading} onClick={() => check ? certs.reload() : setCheck(true)}>
                    {check ? 'Recheck expiry' : 'Check expiry'}</button>}
            </> : 'Controller certificate'}
        </div>
        {!enabled && tls.secretName && <p className="inspection-message">Expiry unavailable · Certificate Viewer disabled</p>}
        <ReadNotice state={certs} resource="linked certificate" />
        {first && <>
            <p className={first.isExpired || first.isNotYetValid || first.daysUntilExpiry <= 7 ? 'inspection-message warning' : 'inspection-message'}>
                First certificate · {first.isExpired ? 'Expired' : first.isNotYetValid ? 'Not yet valid' : first.daysUntilExpiry + 'd left'} · {first.notAfter}
            </p>
            {earliest !== first && <p>Earliest expiry in bundle · {earliest?.notAfter}</p>}
            {tls.hosts?.map((host: string) => <p key={host}>{host} · {first.dnsNames?.some((n: string) => matchesDNSName(n, host)) ?
                'DNS SAN match' : <span className="inspection-warning">No matching DNS SAN</span>}</p>)}
        </>}
    </div>;
}

export function IngressRoutes({ ingress }: { ingress: any }) {
    const { navigateWithSearch } = useUI();
    const routes = ingressRoutes(ingress);
    const ns = ingress.metadata.namespace;
    const services = useRelated<any[]>('route-services/' + ns, !!ns && routes.some(r => !!r.service), () => ListServices('', ns));
    const byName = new Map(services.value?.filter(s => s.metadata.namespace === ns).map(s => [s.metadata.name, s]));
    const hosts = [...new Set(routes.map(r => r.host))];
    const tls = ingress.spec?.tls ?? [];
    return <>
        <section className="inspection-card">
            <div className="inspection-line"><h3>Routes · {routes.length}</h3>
                {ingress.spec?.ingressClassName && <ObjectLink kind="IngressClass" name={ingress.spec.ingressClassName} />}</div>
            <ReadNotice state={services} resource="backend Services" />
            {hosts.map(host => <details key={host} open={hosts.length <= 4} className="mb-2">
                <summary className="cursor-pointer text-sm font-medium mb-2">{host}
                    {tls.some((entry: any) => entry.hosts?.includes(host)) && <span className="text-primary"> · TLS</span>}</summary>
                <div className="inspection-table"><table aria-label={host + ' routes'}>
                    <thead><tr><th>Path</th><th>Backend</th><th>Port</th><th>Lookup</th></tr></thead>
                    <tbody>{routes.filter(r => r.host === host).map(r => {
                        const service = byName.get(r.service);
                        return <tr key={r.field}>
                            <td className="wrap" title={r.field}><code>{r.path}</code><div>{r.match}</div></td>
                            <td className="wrap">{service ? <ObjectLink kind="Service" item={service} /> :
                                r.service || (r.resource ? r.resource.kind + '/' + r.resource.name : '—')}</td>
                            <td>{r.port ?? '—'}</td>
                            <td className="wrap">{!r.service ? 'Resource backend' : services.denied ? 'Access denied' :
                                services.error ? 'Lookup unavailable' : services.loading ? 'Reading…' :
                                !service ? <span className="inspection-warning">Missing Service</span> :
                                !routePort(service, r) ? <span className="inspection-warning">Port missing</span> :
                                <button className="inspection-link" onClick={() => navigateWithSearch('services', `name:"${r.service}" namespace:"${ns}"`)}>
                                    Found · show in list</button>}</td>
                        </tr>;
                    })}</tbody>
                </table></div>
            </details>)}
            {!hosts.length && <p className="inspection-message">No HTTP routes or default backend reported.</p>}
        </section>
        {!!tls.length && <section className="inspection-card">
            <h3>TLS references</h3>
            {tls.map((entry: any, i: number) => <TLSReference key={i} ingress={ingress} tls={entry} />)}
        </section>}
    </>;
}
