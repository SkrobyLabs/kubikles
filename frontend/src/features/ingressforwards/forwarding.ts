import type { IngressForwardProfile } from '~/hooks/useIngressForwardProfiles';
import { isWindowsPlatform } from '~/utils/platform';

export function isForwardActive(profile: IngressForwardProfile) {
    return profile.active || ['starting', 'running', 'reconnecting', 'stopping'].includes(profile.status);
}

export function domainConflict(id: string, domains: string[], profiles: IngressForwardProfile[]) {
    for (const other of profiles) {
        if (id === other.id || !(isForwardActive(other) || other.cleanupPending)) continue;
        for (const domain of domains) {
            const overlap = other.domains.find(owned => domain === owned || domain.endsWith('.' + owned) || owned.endsWith('.' + domain));
            if (overlap) return `${domain} overlaps ${overlap} in “${other.label || other.context}”. ${other.cleanupPending ? 'Finish cleanup for' : 'Stop'} that forward or change the suffix before starting.`;
        }
    }
    return '';
}

export function parseIngressDomains(value: string): string[] {
    return [...new Set(value.split(/[\s,;]+/).map(domain =>
        domain.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, ''),
    ).filter(Boolean))];
}

// Fast feedback for typing mistakes. Public suffix and final ownership checks
// still run in Go, including for profiles saved outside the editor.
export function domainProblem(value: string): string {
    for (const token of value.split(/[\s,;]+/).filter(Boolean)) {
        const [domain] = parseIngressDomains(token);
        if (!domain || domain.length > 253 || !domain.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(domain)
            || domain.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
            return `“${token}” needs a DNS name such as dev.example.com, without a protocol, port or path.`;
        }
    }
    return '';
}

export function coveringSuffix(host: string, suffixes: ReadonlySet<string>) {
    let suffix = host.replace(/^\*\./, '');
    while (suffix) {
        if (suffixes.has(suffix)) return suffix;
        const dot = suffix.indexOf('.');
        if (dot < 0) break;
        suffix = suffix.slice(dot + 1);
    }
    return '';
}

export function rankDomains(domains: string[], hosts: string[]) {
    const suffixes = new Set(domains);
    const counts = new Map(domains.map(domain => [domain, 0]));
    for (const host of hosts) {
        const suffix = coveringSuffix(host, suffixes);
        if (suffix) counts.set(suffix, counts.get(suffix)! + 1);
    }
    return Array.from(counts, ([suffix, count]) => ({ suffix, count })).sort((a, b) => b.count - a.count);
}

export function forwardingErrorHelp(message: string) {
    if (isWindowsPlatform() && /listen for DNS (TCP|UDP)/i.test(message)) return 'Check which DNS service is using port 53 on this computer. Windows needs both TCP and UDP.';
    if (/listen for HTTPS?:/i.test(message)) return `Check which application is using local port ${/listen for HTTPS:/i.test(message) ? '443' : '80'}, then try again.`;
    if (/timed out waiting for ingress tunnels|tunnel stopped before becoming ready/i.test(message)) return 'Check the cluster connection, controller service and service ports, then try again.';
    if (/authorization was cancelled|administrator approval|DNS setup was cancelled/i.test(message)) return 'Retry and approve the administrator prompt to update local DNS.';
    return '';
}
