import React from 'react';
import type { IngressForwardProfile } from '~/hooks/useIngressForwardProfiles';
import { isForwardActive } from '~/features/ingressforwards/forwarding';
import { isWindowsPlatform, isMacPlatform } from '~/utils/platform';

function listeners(profile: IngressForwardProfile) {
    const { httpPort, httpsPort } = profile.controller;
    return [httpPort && '80 → ' + httpPort, httpsPort && '443 → ' + httpsPort].filter(Boolean).join(' · ') || 'None';
}

export function RoutingImpact({ profile, profiles, draft = false, matches }: {
    profile: IngressForwardProfile; profiles: IngressForwardProfile[]; draft?: boolean; matches?: number;
}) {
    const { controller, domains } = profile;
    const overlaps = profiles.filter(p => p.id !== profile.id && (p.cleanupPending || isForwardActive(p))).flatMap(other =>
        domains.flatMap(domain => other.domains.filter(d => d === domain || domain.endsWith('.' + d) || d.endsWith('.' + domain))
            .map(conflict => ({ domain, conflict, other }))));
    const action = profile.cleanupPending ? 'Pending removal' : !draft && isForwardActive(profile) ? 'In use' : 'On start';
    const windows = isWindowsPlatform();
    return <div className="mt-2 rounded-lg border border-border bg-background p-3 text-xs">
        <div className="inspection-line">
            <h3 className="mr-auto font-semibold">{action} · local routing</h3>
            {matches != null && <span>{matches} known hosts covered</span>}
        </div>
        <div className="inspection-table">
            <table aria-label="Forward listeners and suffixes">
                <thead><tr><th>Context / controller</th><th>Local → Service</th><th>Suffix</th><th>State</th></tr></thead>
                <tbody><tr>
                    <td className="wrap">{profile.context} / {controller.namespace || '…'} / {controller.name || '…'}</td>
                    <td>{listeners(profile)}</td><td className="wrap">{domains.join(', ') || '—'}</td><td>{action}</td>
                </tr>
                {overlaps.map(({ domain, conflict, other }) =>
                    <tr key={other.id + domain + conflict} className="inspection-warning">
                        <td className="wrap">{other.context} / {other.controller.namespace} / {other.controller.name}</td>
                        <td>{listeners(other)}</td>
                        <td className="wrap">{domain} overlaps {conflict}</td>
                        <td>{other.cleanupPending ? 'Cleanup pending' : other.status}</td>
                    </tr>)}
                </tbody>
            </table>
        </div>
        <p className="inspection-message">Profiles share the local router. Each suffix includes future subdomains. Saving alone leaves DNS unchanged.</p>
        {domains.length > 0 && <details open={profile.cleanupPending || !!overlaps.length}>
            <summary className="inspection-link cursor-pointer">DNS rules · {domains.length}</summary>
            <ul className="mt-2 max-h-40 overflow-y-auto">{domains.map(domain =>
                <li key={domain} className="py-1"><code>{windows ? 'NRPT · ' + domain + ' → 127.0.0.1:53' :
                    isMacPlatform() ? '/etc/resolver/' + domain + ' → local resolver' : domain + ' → local resolver'}</code></li>)}</ul>
            <p className="inspection-message">Changing system DNS can require administrator approval. Stopping removes the managed rules.</p>
        </details>}
    </div>;
}
