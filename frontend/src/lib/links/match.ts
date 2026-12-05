/**
 * Finds the recipient's context for the cluster a link names.
 *
 * Evidence, strongest first:
 *   - The kube-system namespace UID. It confirms or rejects a candidate.
 *   - The digest of the API server URL, when that URL is a public name or address.
 *   - The digest of the kubeconfig cluster entry name, when that name has a provider-unique
 *     shape (an EKS ARN, a GKE id). Other cluster names are local labels.
 *
 * Weak evidence: a tunnel, private or local server address (two networks reuse them), a cluster
 * name without a unique shape, and the context name (it is personal). A weak candidate wins only
 * when its cluster UID matches. A candidate whose UID differs never wins.
 *
 * With a cluster UID in the link, the current context is asked first: when it reaches the cluster,
 * the link opens there, whatever the other evidence says. Among the other candidates the current
 * context comes first, then the one the user used most recently, so a link does not move the user
 * from one credential to another (a read-only context to an admin one) because of a name. The
 * evidence and the context name only break the last ties.
 */

import type { LinkCluster } from './codec';

/** A kubeconfig context as the backend describes it for links (GetLinkContexts). */
export interface LinkContextInfo {
    name: string;
    serverKey?: string;
    clusterKey?: string;
    loopback?: boolean;
    weakServer?: boolean;
    /** The cluster entry name has a provider-unique shape (EKS ARN, GKE id). */
    uniqueCluster?: boolean;
    silentAuth?: boolean;
    current?: boolean;
    /** When the user last switched to this context (milliseconds), from the context list. */
    lastUsed?: number;
}

export interface ContextCandidate {
    name: string;
    score: number;
    strong: boolean;
    reasons: string[];
}

/** Candidates for the link's cluster, best first. Contexts with no evidence are left out. */
export function rankContexts(ref: LinkCluster, contexts: LinkContextInfo[]): ContextCandidate[] {
    const out: Array<ContextCandidate & { current: boolean; evidence: number; named: boolean; lastUsed: number }> = [];
    for (const ctx of contexts) {
        let score = 0;
        let strong = false;
        const reasons: string[] = [];
        if (ref.serverKey && ctx.serverKey === ref.serverKey) {
            if (ctx.weakServer) {
                score += 20;
                reasons.push(ctx.loopback ? 'same tunnel address' : 'same private address');
            } else {
                score += 100;
                strong = true;
                reasons.push('same API server');
            }
        }
        if (ref.clusterKey && ctx.clusterKey === ref.clusterKey) {
            if (ctx.uniqueCluster) {
                score += 60;
                strong = true;
                reasons.push('same cluster name');
            } else {
                score += 10;
                reasons.push('same local cluster name');
            }
        }
        const evidence = score;
        const named = !!ref.context && ctx.name === ref.context;
        if (named) {
            score += 5;
            reasons.push('same context name');
        }
        if (score === 0) continue;
        out.push({ name: ctx.name, score, strong, reasons, current: !!ctx.current, evidence, named, lastUsed: ctx.lastUsed ?? 0 });
    }
    // Strong first; then the current context; then recent use; then the evidence about the
    // cluster. The context name decides only between candidates that are equal in all of these.
    return out
        .sort((a, b) => Number(b.strong) - Number(a.strong)
            || Number(b.current) - Number(a.current)
            || b.lastUsed - a.lastUsed
            || b.evidence - a.evidence
            || Number(b.named) - Number(a.named)
            || a.name.localeCompare(b.name))
        .map(({ name, score, strong, reasons }) => ({ name, score, strong, reasons }));
}

/** What a cluster search reports (FindContextByClusterUID). */
export interface SearchSummary {
    context: string;
    /** Every context that matched, by name. The backend does not know the order of use. */
    matches?: string[];
    probed: number;
    skippedInteractive: number;
    notProbed: number;
    timedOut: boolean;
}

export interface ResolveDeps {
    contexts: LinkContextInfo[];
    /**
     * kube-system UID of a context, '' when it cannot be read. allowExec false asks the backend
     * not to start an exec or auth-provider login for it.
     */
    probe: (context: string, allowExec: boolean) => Promise<string>;
    /** Last resort: a search of the contexts not probed yet. */
    search?: (uid: string, skip: string[]) => Promise<SearchSummary>;
    cancelled?: () => boolean;
    /** Upper bound of ranked candidates to probe. */
    maxProbes?: number;
    /** Upper bound of tunnel contexts to probe when no candidate is strong. */
    maxTunnelProbes?: number;
}

export type ResolveResult =
    | {
        ok: true;
        name: string;
        /** True when the cluster UID confirms the context. */
        verified: boolean;
        reasons: string[];
    }
    | {
        ok: false;
        reason: 'mismatch' | 'not-found' | 'cancelled';
        /** Candidates that reach another cluster (their UID differs). */
        mismatched: string[];
        /** Weak candidates that could not be checked. */
        unchecked: string[];
        search?: SearchSummary;
    };

/** Of the contexts a probe or the search confirmed: the current one, else the most recently used, else by name. */
function pickMatch(matches: readonly string[], contexts: LinkContextInfo[], mismatched: string[]): string | undefined {
    const names = new Set(matches);
    const found = contexts.filter(c => names.has(c.name) && !mismatched.includes(c.name));
    found.sort((a, b) => Number(!!b.current) - Number(!!a.current) || (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return found[0]?.name;
}

/**
 * Picks the context to open the link in. Ranked candidates are probed best first: the first that
 * confirms the UID wins. Only strong candidates may start a login, because the link would switch
 * to them anyway. Without a confirmation, the best strong candidate whose UID cannot be read wins.
 * Then tunnel contexts and finally the other contexts are searched by UID, without logins.
 */
export async function resolveContext(ref: LinkCluster, deps: ResolveDeps): Promise<ResolveResult> {
    const cancelled = deps.cancelled ?? (() => false);
    const ranked = rankContexts(ref, deps.contexts);
    const mismatched: string[] = [];
    const unchecked: string[] = [];
    const fail = (reason: 'mismatch' | 'not-found' | 'cancelled', search?: SearchSummary): ResolveResult =>
        ({ ok: false, reason, mismatched, unchecked, search });

    if (!ref.uid) {
        // Without a UID nothing can be confirmed: only strong evidence opens the link.
        const best = ranked.find(c => c.strong);
        if (best) return { ok: true, name: best.name, verified: false, reasons: best.reasons };
        unchecked.push(...ranked.map(c => c.name));
        return fail('not-found');
    }

    const want = ref.uid.toLowerCase();
    const probe = async (name: string, allowExec: boolean): Promise<string> => {
        try {
            return ((await deps.probe(name, allowExec)) || '').toLowerCase();
        } catch {
            return '';
        }
    };

    const probed = new Set<string>();
    const answers = new Map<string, string>();
    const ask = async (name: string, allowExec: boolean): Promise<string> => {
        probed.add(name);
        if (!answers.has(name)) answers.set(name, await probe(name, allowExec));
        return answers.get(name) ?? '';
    };
    // The current context first: the user is logged in there, so the backend asks it without a
    // new login, and a match keeps the user on the credential they chose.
    const current = deps.contexts.find(c => c.current);
    if (current) {
        const uid = await ask(current.name, true);
        if (cancelled()) return fail('cancelled');
        if (uid === want) {
            const cand = ranked.find(c => c.name === current.name);
            return { ok: true, name: current.name, verified: true, reasons: [...(cand?.reasons ?? []), 'same cluster UID'] };
        }
    }
    let strongUnverified: ContextCandidate | undefined;
    for (const cand of ranked.slice(0, deps.maxProbes ?? 4)) {
        const uid = await ask(cand.name, cand.strong);
        if (cancelled()) return fail('cancelled');
        if (uid === want) {
            return { ok: true, name: cand.name, verified: true, reasons: [...cand.reasons, 'same cluster UID'] };
        }
        if (uid) {
            mismatched.push(cand.name);
        } else if (cand.strong) {
            strongUnverified ??= cand;
        } else {
            unchecked.push(cand.name);
        }
    }
    if (strongUnverified) {
        return { ok: true, name: strongUnverified.name, verified: false, reasons: strongUnverified.reasons };
    }

    // A tunnel (loopback server) hides the cluster behind it: its address and names differ per
    // person. Ask the tunnel contexts for their cluster UID.
    const tunnels = deps.contexts
        .filter(c => c.loopback && !probed.has(c.name))
        .slice(0, deps.maxTunnelProbes ?? 8);
    if (tunnels.length > 0) {
        const uids = await Promise.all(tunnels.map(c => probe(c.name, false)));
        if (cancelled()) return fail('cancelled');
        tunnels.forEach(c => probed.add(c.name));
        const hit = pickMatch(tunnels.filter((_, i) => uids[i] === want).map(c => c.name), deps.contexts, mismatched);
        if (hit) return { ok: true, name: hit, verified: true, reasons: ['same cluster UID behind a tunnel'] };
    }

    // The same cluster can have another address here (a DNS name for an IP, a load balancer).
    let summary: SearchSummary | undefined;
    if (deps.search) {
        try {
            summary = await deps.search(want, [...probed]);
        } catch {
            summary = undefined;
        }
        if (cancelled()) return fail('cancelled');
        const matches = summary?.matches?.length ? summary.matches : summary?.context ? [summary.context] : [];
        const name = pickMatch(matches, deps.contexts, mismatched);
        if (name) return { ok: true, name, verified: true, reasons: ['same cluster UID'] };
    }
    return fail(mismatched.length > 0 ? 'mismatch' : 'not-found', summary);
}
