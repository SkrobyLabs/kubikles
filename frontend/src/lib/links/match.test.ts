import { describe, expect, it } from 'vitest';
import { rankContexts, resolveContext, type LinkContextInfo, type ResolveDeps, type SearchSummary } from './match';

const UID = '3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f';
const OTHER_UID = '00000000-1111-4222-8333-444444444444';

// Digests are opaque to this module: short fixed strings stand in for the 24-hex-char keys.
const PROD_SERVER = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const DEV_SERVER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const TUNNEL_SERVER = 'cccccccccccccccccccccccc';
const PROD_ARN = 'dddddddddddddddddddddddd';
const MINIKUBE = 'eeeeeeeeeeeeeeeeeeeeeeee';

const CONTEXTS: LinkContextInfo[] = [
    { name: 'prod', serverKey: PROD_SERVER, clusterKey: PROD_ARN, uniqueCluster: true },
    { name: 'my-dev', serverKey: DEV_SERVER, clusterKey: 'ffffffffffffffffffffffff', current: true },
    { name: 'tunnel', serverKey: TUNNEL_SERVER, loopback: true, weakServer: true, silentAuth: true },
    { name: 'laptop', serverKey: '111111111111111111111111', clusterKey: MINIKUBE },
    { name: 'staging', serverKey: '222222222222222222222222', clusterKey: '333333333333333333333333' },
];

function deps(uids: Record<string, string>, extra: Partial<ResolveDeps> = {}): ResolveDeps & { calls: Array<[string, boolean]> } {
    const calls: Array<[string, boolean]> = [];
    return {
        contexts: CONTEXTS,
        probe: async (name, allowExec) => {
            calls.push([name, allowExec]);
            return uids[name] ?? '';
        },
        calls,
        ...extra,
    };
}

describe('rankContexts', () => {
    it('ranks a public server match as strong evidence under another context name', () => {
        const ranked = rankContexts({ context: 'dev', serverKey: DEV_SERVER }, CONTEXTS);
        expect(ranked[0]).toMatchObject({ name: 'my-dev', strong: true });
    });

    it('ranks a cluster name match (ARN digest) as strong', () => {
        expect(rankContexts({ context: 'x', clusterKey: PROD_ARN }, CONTEXTS)[0]).toMatchObject({ name: 'prod', strong: true });
    });

    it('treats a tunnel or private address as weak', () => {
        expect(rankContexts({ context: 'bastion', serverKey: TUNNEL_SERVER }, CONTEXTS)[0]).toMatchObject({ name: 'tunnel', strong: false });
    });

    it('treats a cluster name without a provider-unique shape as weak', () => {
        expect(rankContexts({ context: 'x', clusterKey: MINIKUBE }, CONTEXTS)[0]).toMatchObject({ name: 'laptop', strong: false });
    });

    it('treats the context name as weak evidence only', () => {
        const ranked = rankContexts({ context: 'staging' }, CONTEXTS);
        expect(ranked).toEqual([{ name: 'staging', score: 5, strong: false, reasons: ['same context name'] }]);
    });

    it('puts the current context first among contexts of one cluster, above a context name match', () => {
        // The receiver is on a read-only context; the link names their admin context of the same cluster.
        const contexts: LinkContextInfo[] = [
            { name: 'prod-admin', serverKey: DEV_SERVER },
            { name: 'prod-ro', serverKey: DEV_SERVER, current: true },
        ];
        expect(rankContexts({ context: 'prod-admin', serverKey: DEV_SERVER }, contexts).map(c => c.name)).toEqual(['prod-ro', 'prod-admin']);
    });

    it('without the current context among them, prefers the context used most recently over a name match', () => {
        const contexts: LinkContextInfo[] = [
            { name: 'prod-admin', serverKey: DEV_SERVER, lastUsed: 1000 },
            { name: 'prod-ro', serverKey: DEV_SERVER, lastUsed: 5000 },
            { name: 'elsewhere', serverKey: PROD_SERVER, current: true },
        ];
        expect(rankContexts({ context: 'prod-admin', serverKey: DEV_SERVER }, contexts).map(c => c.name)).toEqual(['prod-ro', 'prod-admin']);
        const unused = contexts.map(c => ({ ...c, lastUsed: undefined }));
        expect(rankContexts({ context: 'prod-admin', serverKey: DEV_SERVER }, unused).map(c => c.name)).toEqual(['prod-admin', 'prod-ro']);
    });

    it('keeps strong evidence above a weak current context', () => {
        const contexts: LinkContextInfo[] = [
            { name: 'tunnel', serverKey: TUNNEL_SERVER, loopback: true, weakServer: true, current: true },
            { name: 'prod', serverKey: PROD_SERVER },
        ];
        expect(rankContexts({ context: 'x', serverKey: PROD_SERVER, clusterKey: undefined }, contexts).map(c => c.name)).toEqual(['prod']);
        expect(rankContexts({ context: 'tunnel', serverKey: PROD_SERVER }, contexts).map(c => c.name)).toEqual(['prod', 'tunnel']);
    });

    it('leaves out contexts without evidence', () => {
        expect(rankContexts({ context: 'nothing', serverKey: '999999999999999999999999' }, CONTEXTS)).toEqual([]);
    });
});

describe('resolveContext', () => {
    it('confirms a candidate by cluster UID', async () => {
        const res = await resolveContext({ context: 'dev', serverKey: DEV_SERVER, uid: UID }, deps({ 'my-dev': UID }));
        expect(res).toMatchObject({ ok: true, name: 'my-dev', verified: true });
    });

    it('moves on when the top candidate reaches another cluster and a lower one matches', async () => {
        const d = deps({ prod: OTHER_UID, staging: UID });
        const res = await resolveContext({ context: 'staging', clusterKey: PROD_ARN, uid: UID }, d);
        // The current context is asked first; then the candidates in rank order.
        expect(d.calls.map(c => c[0])).toEqual(['my-dev', 'prod', 'staging']);
        expect(res).toMatchObject({ ok: true, name: 'staging', verified: true });
    });

    it('never returns strong evidence whose UID differs, not even as a fallback', async () => {
        const res = await resolveContext({ context: 'x', serverKey: PROD_SERVER, uid: UID }, deps({ prod: OTHER_UID }));
        expect(res).toMatchObject({ ok: false, reason: 'mismatch', mismatched: ['prod'] });
    });

    it('opens a strong candidate whose UID cannot be read, as unverified', async () => {
        const res = await resolveContext({ context: 'x', serverKey: DEV_SERVER, uid: UID }, deps({}));
        expect(res).toMatchObject({ ok: true, name: 'my-dev', verified: false });
    });

    it('never opens a weak candidate that the UID does not confirm', async () => {
        const byName = await resolveContext({ context: 'staging', uid: UID }, deps({}));
        expect(byName).toMatchObject({ ok: false, reason: 'not-found', unchecked: ['staging'] });
        const byTunnel = await resolveContext({ context: 'b', serverKey: TUNNEL_SERVER, uid: UID }, deps({}));
        expect(byTunnel).toMatchObject({ ok: false, reason: 'not-found' });
    });

    it('opens a weak candidate that the UID confirms', async () => {
        const res = await resolveContext({ context: 'b', serverKey: TUNNEL_SERVER, uid: UID }, deps({ tunnel: UID }));
        expect(res).toMatchObject({ ok: true, name: 'tunnel', verified: true });
    });

    it('lets only strong candidates start a login', async () => {
        const d = deps({});
        await resolveContext({ context: 'staging', serverKey: DEV_SERVER, uid: UID }, d);
        expect(d.calls).toContainEqual(['my-dev', true]);
        expect(d.calls).toContainEqual(['staging', false]);
    });

    it('without a UID, opens only strong evidence', async () => {
        expect(await resolveContext({ context: 'x', clusterKey: PROD_ARN }, deps({}))).toMatchObject({ ok: true, name: 'prod', verified: false });
        expect(await resolveContext({ context: 'staging' }, deps({}))).toMatchObject({ ok: false, reason: 'not-found' });
    });

    it('finds the cluster behind a tunnel context with another name and address', async () => {
        const contexts: LinkContextInfo[] = [
            { name: 'decoy', serverKey: '444444444444444444444444' },
            { name: 'bastion', serverKey: '555555555555555555555555', loopback: true, weakServer: true },
            { name: 'other-tunnel', serverKey: '666666666666666666666666', loopback: true, weakServer: true },
        ];
        const d = deps({ bastion: UID, 'other-tunnel': OTHER_UID }, { contexts });
        const res = await resolveContext({ context: 'prod-eu', serverKey: '777777777777777777777777', uid: UID }, d);
        expect(res).toMatchObject({ ok: true, name: 'bastion', verified: true });
        expect(d.calls.every(([, allowExec]) => !allowExec)).toBe(true);
    });

    it('does not probe tunnels when a strong candidate exists', async () => {
        const d = deps({});
        await resolveContext({ context: 'x', serverKey: DEV_SERVER, uid: UID }, d);
        expect(d.calls.map(c => c[0])).toEqual(['my-dev']);
    });

    it('searches the other contexts and skips the ones it probed', async () => {
        const skipped: string[][] = [];
        const search = async (uid: string, skip: string[]): Promise<SearchSummary> => {
            skipped.push(skip);
            return { context: uid === UID ? 'my-dev' : '', probed: 3, skippedInteractive: 1, notProbed: 0, timedOut: false };
        };
        const res = await resolveContext({ context: 'k3s', serverKey: '888888888888888888888888', uid: UID }, deps({}, { search }));
        expect(res).toMatchObject({ ok: true, name: 'my-dev', verified: true });
        expect(skipped[0]).toEqual(['my-dev', 'tunnel']);
    });

    it('ignores a search result that is unknown or was rejected', async () => {
        const unknown = await resolveContext({ context: 'x', uid: UID }, deps({}, {
            search: async () => ({ context: 'not-a-context', probed: 1, skippedInteractive: 0, notProbed: 0, timedOut: false }),
        }));
        expect(unknown).toMatchObject({ ok: false, reason: 'not-found' });
        const rejected = await resolveContext({ context: 'x', serverKey: PROD_SERVER, uid: UID }, deps({ prod: OTHER_UID }, {
            search: async () => ({ context: 'prod', probed: 1, skippedInteractive: 0, notProbed: 0, timedOut: false }),
        }));
        expect(rejected).toMatchObject({ ok: false, reason: 'mismatch' });
    });

    it('of several search matches takes the current context, then the most recently used, then by name', async () => {
        const contexts: LinkContextInfo[] = [
            { name: 'b-old', lastUsed: 100 }, { name: 'c-new', lastUsed: 900 }, { name: 'a-never' }, { name: 'd-here', current: true },
        ];
        const found = (matches: string[]) => resolveContext({ context: 'x', uid: UID }, deps({}, {
            contexts,
            search: async () => ({ context: matches[0] ?? '', matches, probed: 4, skippedInteractive: 0, notProbed: 0, timedOut: false }),
        }));
        expect(await found(['a-never', 'b-old', 'c-new', 'd-here'])).toMatchObject({ ok: true, name: 'd-here', verified: true });
        expect(await found(['a-never', 'b-old', 'c-new'])).toMatchObject({ ok: true, name: 'c-new' });
        expect(await found(['a-never', 'b-old'])).toMatchObject({ ok: true, name: 'b-old' });
        expect(await found(['a-never', 'not-a-context'])).toMatchObject({ ok: true, name: 'a-never' });
    });

    it('reports the search summary when nothing matches', async () => {
        const summary = { context: '', probed: 4, skippedInteractive: 2, notProbed: 1, timedOut: true };
        const res = await resolveContext({ context: 'x', uid: UID }, deps({}, { search: async () => summary }));
        expect(res).toMatchObject({ ok: false, reason: 'not-found', search: summary });
    });

    it('keeps the user on the current context when its UID matches, even with weaker evidence', async () => {
        const contexts: LinkContextInfo[] = [
            { name: 'prod-admin', serverKey: PROD_SERVER },
            { name: 'prod-ro-private', serverKey: '999999999999999999999999', weakServer: true, current: true },
        ];
        const d = deps({ 'prod-admin': UID, 'prod-ro-private': UID }, { contexts });
        const res = await resolveContext({ context: 'prod-admin', serverKey: PROD_SERVER, uid: UID }, d);
        expect(res).toMatchObject({ ok: true, name: 'prod-ro-private', verified: true });
        expect(d.calls).toEqual([['prod-ro-private', true]]);
    });

    it('of several tunnel matches takes the most recently used one', async () => {
        const contexts: LinkContextInfo[] = [
            { name: 'a-admin', serverKey: '555555555555555555555555', loopback: true, weakServer: true, lastUsed: 5 },
            { name: 'b-readonly', serverKey: '666666666666666666666666', loopback: true, weakServer: true, lastUsed: 90 },
        ];
        const res = await resolveContext({ context: 'x', serverKey: '777777777777777777777777', uid: UID }, deps({ 'a-admin': UID, 'b-readonly': UID }, { contexts }));
        expect(res).toMatchObject({ ok: true, name: 'b-readonly', verified: true });
    });

    it('prefers the most recently used strong candidate over more name evidence', () => {
        const contexts: LinkContextInfo[] = [
            { name: 'admin', serverKey: PROD_SERVER, clusterKey: PROD_ARN, uniqueCluster: true, lastUsed: 10 },
            { name: 'readonly', serverKey: PROD_SERVER, lastUsed: 500 },
        ];
        expect(rankContexts({ context: 'admin', serverKey: PROD_SERVER, clusterKey: PROD_ARN }, contexts).map(c => c.name)).toEqual(['readonly', 'admin']);
    });

    it('treats a probe or search that throws as no answer', async () => {
        const res = await resolveContext({ context: 'x', serverKey: DEV_SERVER, uid: UID }, {
            contexts: CONTEXTS,
            probe: async () => { throw new Error('boom'); },
            search: async () => { throw new Error('boom'); },
        });
        expect(res).toMatchObject({ ok: true, name: 'my-dev', verified: false });
    });

    it('probes at most maxProbes ranked candidates', async () => {
        const contexts: LinkContextInfo[] = Array.from({ length: 6 }, (_, i) => ({ name: `c${i}`, serverKey: DEV_SERVER }));
        const d = deps(Object.fromEntries(contexts.map(c => [c.name, OTHER_UID])), { contexts, maxProbes: 2 });
        await resolveContext({ context: 'x', serverKey: DEV_SERVER, uid: UID }, d);
        expect(d.calls.map(c => c[0])).toEqual(['c0', 'c1']);
    });

    it('stops when cancelled', async () => {
        let cancel = false;
        const res = await resolveContext({ context: 'x', serverKey: DEV_SERVER, uid: UID }, {
            contexts: CONTEXTS,
            probe: async () => { cancel = true; return ''; },
            cancelled: () => cancel,
        });
        expect(res).toMatchObject({ ok: false, reason: 'cancelled' });
    });
});
