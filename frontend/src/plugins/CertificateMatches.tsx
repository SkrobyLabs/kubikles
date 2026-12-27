import React, { createContext, useContext } from 'react';

// Host-side presentation only. The editor-action input remains PEM blocks,
// with no Secret, Ingress object or key material added to its props.
const Links = createContext<{ hosts: string[]; available: boolean; checked: boolean } | undefined>(undefined);
export const CertificateLinks = Links.Provider;

export function matchesDNSName(pattern: string, hostname: string) {
    const canonical = (s: string) => s.toLowerCase().replace(/\.$/, '');
    const name = canonical(pattern);
    const host = canonical(hostname);
    if (!host || !name) return false;
    if (name === host) return true;
    if (!name.startsWith('*.') || !host.includes('.')) return false;
    const firstDot = host.indexOf('.');
    return firstDot > 0 && host.slice(firstDot) === name.slice(1);
}

export function CertificateMatches({ names }: { names?: string[] }) {
    const links = useContext(Links);
    if (!links) return null;
    return <section className="inspection-card">
        <h3>Ingress hosts · selected certificate</h3>
        {!links.checked ? <p className="inspection-message">Use Find consumers in Keys to load linked TLS hosts.</p> :
            !links.available ? <p className="inspection-message warning">Ingress references unavailable.</p> :
            !links.hosts.length ? <p className="inspection-message">No explicit TLS hosts reference this Secret.</p> :
            links.hosts.map(host => {
                const match = names?.find(n => matchesDNSName(n, host));
                return <div className="flex justify-between gap-2 text-xs mt-2" key={host}>
                    <code>{host}</code>
                    {match ? <span className="inspection-good">SAN matches {match}</span> :
                        <span className="inspection-warning">No matching DNS SAN</span>}
                </div>;
            })}
    </section>;
}
