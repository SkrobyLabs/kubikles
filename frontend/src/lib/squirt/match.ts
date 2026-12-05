/**
 * Finds the recipient's context for the cluster a squirt names. Context names are personal, so
 * they count least. The API server URL and the kubeconfig cluster name (EKS ARN, GKE id) are
 * strong evidence. A loopback server (an SSH or kubectl tunnel) says nothing about the cluster
 * behind it, so it is weak evidence. The kube-system namespace UID, when both sides can read it,
 * confirms or rejects a candidate (see resolveContext).
 */

import { sanitizeServer, type SquirtCluster } from './codec';

export interface ContextInfo {
    name: string;
    cluster?: string;
    server?: string;
}

export interface ContextCandidate {
    name: string;
    score: number;
    strong: boolean;
    reasons: string[];
}

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal|kubernetes\.docker\.internal)$/i;

/** Server URL in a form two kubeconfigs share: lower-case host, default port removed, no trailing slash. */
export function normalizeServer(value: string | undefined): string | undefined {
    const clean = sanitizeServer(value);
    if (!clean) return undefined;
    const url = new URL(clean);
    const port = url.port && !((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) ? `:${url.port}` : '';
    return `${url.protocol}//${url.hostname.toLowerCase()}${port}${url.pathname.replace(/\/+$/, '')}`;
}

export function isLoopbackServer(value: string | undefined): boolean {
    const norm = normalizeServer(value);
    if (!norm) return false;
    return LOOPBACK.test(new URL(norm).hostname);
}

/** Candidates for the squirt's cluster, best first. Contexts with no evidence are left out. */
export function rankContexts(ref: SquirtCluster, contexts: ContextInfo[], current?: string): ContextCandidate[] {
    const wantServer = normalizeServer(ref.server);
    const wantLoopback = isLoopbackServer(ref.server);
    const out: ContextCandidate[] = [];
    for (const ctx of contexts) {
        let score = 0;
        let strong = false;
        const reasons: string[] = [];
        const server = normalizeServer(ctx.server);
        if (wantServer && server && server === wantServer) {
            if (wantLoopback) {
                score += 20;
                reasons.push('same tunnel address');
            } else {
                score += 100;
                strong = true;
                reasons.push('same API server');
            }
        }
        if (ref.cluster && ctx.cluster && ref.cluster === ctx.cluster) {
            score += 60;
            strong = true;
            reasons.push('same cluster name');
        }
        if (ref.context && ctx.name === ref.context) {
            score += 30;
            reasons.push('same context name');
        }
        if (score === 0) continue;
        if (ctx.name === current) score += 1; // Ties stay on the current context.
        out.push({ name: ctx.name, score, strong, reasons });
    }
    return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

export type IdentityCheck = 'match' | 'mismatch' | 'unknown';

export interface ResolvedContext {
    name: string;
    /** 'match': the cluster UID confirms it. 'unknown': it could not be checked. */
    verified: IdentityCheck;
    weak: boolean;
    reasons: string[];
}

export interface ResolveDeps {
    contexts: ContextInfo[];
    current?: string;
    /** kube-system UID of a context, '' when it cannot be read. */
    clusterUid: (context: string) => Promise<string>;
    /** Upper bound of ranked candidates to probe. */
    maxProbes?: number;
    /** Upper bound of tunnel contexts to probe when no candidate is strong. */
    maxTunnelProbes?: number;
    /**
     * Last resort: finds a context of the cluster with this UID among the contexts not probed
     * yet ('' when none). The host decides which contexts it may probe without a login prompt.
     */
    searchAll?: (uid: string, skip: string[]) => Promise<string>;
    /** Called for each candidate the cluster UID rejects: it reaches another cluster. */
    onMismatch?: (context: string) => void;
}

/**
 * Picks the context to open the squirt in, or null. With a cluster UID in the squirt, candidates
 * are probed best first: the first that confirms the UID wins, a candidate whose UID differs is
 * rejected. Without a confirmation the best strong candidate wins, then the best weak one.
 */
export async function resolveContext(ref: SquirtCluster, deps: ResolveDeps): Promise<ResolvedContext | null> {
    const ranked = rankContexts(ref, deps.contexts, deps.current);
    if (ranked.length === 0 && !ref.uid) return null;
    if (!ref.uid) {
        const best = ranked[0];
        return { name: best.name, verified: 'unknown', weak: !best.strong, reasons: best.reasons };
    }
    const maxProbes = deps.maxProbes ?? 4;
    const want = ref.uid.toLowerCase();
    const probe = async (name: string): Promise<string> => {
        try {
            return ((await deps.clusterUid(name)) || '').toLowerCase();
        } catch {
            return '';
        }
    };
    const probed = new Set<string>();
    const unverified: ContextCandidate[] = [];
    for (const cand of ranked.slice(0, maxProbes)) {
        probed.add(cand.name);
        const uid = await probe(cand.name);
        if (uid && uid === want) {
            return { name: cand.name, verified: 'match', weak: false, reasons: [...cand.reasons, 'same cluster UID'] };
        }
        if (!uid) unverified.push(cand);
        else deps.onMismatch?.(cand.name);
    }
    const fallback = unverified.find(c => c.strong) ?? unverified[0];
    if (fallback?.strong) return { name: fallback.name, verified: 'unknown', weak: false, reasons: fallback.reasons };

    // A tunnel (loopback server) hides the cluster behind it: its server URL and names differ
    // per person. Without strong evidence, ask the tunnel contexts for their cluster UID.
    const tunnels = deps.contexts
        .filter(c => !probed.has(c.name) && isLoopbackServer(c.server))
        .slice(0, deps.maxTunnelProbes ?? 8);
    if (tunnels.length > 0) {
        const uids = await Promise.all(tunnels.map(c => probe(c.name)));
        const hit = tunnels.find((_, i) => uids[i] === want);
        if (hit) return { name: hit.name, verified: 'match', weak: false, reasons: ['same cluster UID behind a tunnel'] };
        tunnels.forEach(c => probed.add(c.name));
    }

    // The same cluster can have another address here (a DNS name for an IP, a load balancer).
    if (deps.searchAll) {
        let name = '';
        try {
            name = await deps.searchAll(ref.uid, [...probed]);
        } catch {
            name = '';
        }
        if (name && deps.contexts.some(c => c.name === name)) {
            return { name, verified: 'match', weak: false, reasons: ['same cluster UID'] };
        }
    }
    if (!fallback) return null;
    return { name: fallback.name, verified: 'unknown', weak: true, reasons: fallback.reasons };
}
