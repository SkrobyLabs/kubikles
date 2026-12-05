import { describe, expect, it } from 'vitest';
import { isLoopbackServer, normalizeServer, rankContexts, resolveContext, type ContextInfo } from './match';

const UID = '3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f';
const OTHER_UID = '00000000-1111-4222-8333-444444444444';

const CONTEXTS: ContextInfo[] = [
    { name: 'prod', cluster: 'arn:aws:eks:eu-west-1:1:cluster/prod', server: 'https://PROD.eks.amazonaws.com' },
    { name: 'my-dev', cluster: 'dev-cluster', server: 'https://dev.example.com:443/' },
    { name: 'tunnel', cluster: 'tunnel', server: 'https://127.0.0.1:6443' },
    { name: 'dev-1-ovh', cluster: 'other', server: 'https://elsewhere.example.com' },
];

describe('normalizeServer', () => {
    it('lower-cases the host and drops the default port and trailing slash', () => {
        expect(normalizeServer('https://DEV.example.com:443/')).toBe('https://dev.example.com');
        expect(normalizeServer('https://dev.example.com:6443/k8s/clusters/c-1/')).toBe('https://dev.example.com:6443/k8s/clusters/c-1');
        expect(normalizeServer('not a url')).toBeUndefined();
    });

    it('knows tunnel addresses', () => {
        expect(isLoopbackServer('https://127.0.0.1:6443')).toBe(true);
        expect(isLoopbackServer('https://localhost:8443')).toBe(true);
        expect(isLoopbackServer('https://dev.example.com')).toBe(false);
    });
});

describe('rankContexts', () => {
    it('matches by server under a different context name', () => {
        const ranked = rankContexts({ context: 'dev', server: 'https://dev.example.com' }, CONTEXTS);
        expect(ranked[0]).toMatchObject({ name: 'my-dev', strong: true });
    });

    it('matches by cluster name (ARN)', () => {
        const ranked = rankContexts({ context: 'x', cluster: 'arn:aws:eks:eu-west-1:1:cluster/prod' }, CONTEXTS);
        expect(ranked[0]).toMatchObject({ name: 'prod', strong: true });
    });

    it('ranks a server match above a context name match', () => {
        const ranked = rankContexts({ context: 'dev-1-ovh', server: 'https://dev.example.com' }, CONTEXTS);
        expect(ranked.map(c => c.name)).toEqual(['my-dev', 'dev-1-ovh']);
        expect(ranked[1].strong).toBe(false);
    });

    it('treats a shared tunnel address as weak evidence', () => {
        const ranked = rankContexts({ context: 'bastion', server: 'https://127.0.0.1:6443' }, CONTEXTS);
        expect(ranked[0]).toMatchObject({ name: 'tunnel', strong: false });
    });

    it('leaves out contexts without evidence', () => {
        expect(rankContexts({ context: 'nothing', server: 'https://nowhere.example.com' }, CONTEXTS)).toEqual([]);
    });
});

describe('resolveContext', () => {
    const uids: Record<string, string> = { 'prod': OTHER_UID, 'my-dev': UID, 'tunnel': '', 'dev-1-ovh': OTHER_UID };
    const deps = { contexts: CONTEXTS, clusterUid: async (name: string) => uids[name] ?? '' };

    it('confirms a candidate by cluster UID', async () => {
        const res = await resolveContext({ context: 'dev', server: 'https://dev.example.com', uid: UID }, deps);
        expect(res).toMatchObject({ name: 'my-dev', verified: 'match' });
    });

    it('rejects a context with the same name but another cluster UID', async () => {
        const rejected: string[] = [];
        const res = await resolveContext({ context: 'dev-1-ovh', uid: UID }, { ...deps, onMismatch: n => rejected.push(n) });
        expect(res).toBeNull();
        expect(rejected).toEqual(['dev-1-ovh']);
    });

    it('falls back to an unverified candidate when the UID cannot be read', async () => {
        const res = await resolveContext({ context: 'bastion', server: 'https://127.0.0.1:6443', uid: UID }, deps);
        expect(res).toMatchObject({ name: 'tunnel', verified: 'unknown', weak: true });
    });

    it('takes the best candidate when the squirt has no UID', async () => {
        const res = await resolveContext({ context: 'x', cluster: 'dev-cluster' }, deps);
        expect(res).toMatchObject({ name: 'my-dev', verified: 'unknown', weak: false });
    });

    it('finds the cluster behind a tunnel context with another name', async () => {
        const contexts: ContextInfo[] = [
            { name: 'decoy', cluster: 'decoy', server: 'https://10.9.9.9:6443' },
            { name: 'bastion', cluster: 'tunnel-x', server: 'https://127.0.0.1:16443' },
            { name: 'other-tunnel', cluster: 'tunnel-y', server: 'https://localhost:7443' },
        ];
        const tunnelUids: Record<string, string> = { 'decoy': '', 'bastion': UID, 'other-tunnel': OTHER_UID };
        const res = await resolveContext(
            { context: 'prod-eu', cluster: 'prod-eu', server: 'https://10.0.4.241:6443', uid: UID },
            { contexts, clusterUid: async (n: string) => tunnelUids[n] ?? '' },
        );
        expect(res).toMatchObject({ name: 'bastion', verified: 'match' });
    });

    it('does not probe tunnels when a strong candidate exists', async () => {
        const probed: string[] = [];
        const res = await resolveContext({ context: 'x', server: 'https://dev.example.com', uid: UID }, {
            contexts: CONTEXTS,
            clusterUid: async (n: string) => { probed.push(n); return ''; },
        });
        expect(res).toMatchObject({ name: 'my-dev', verified: 'unknown', weak: false });
        expect(probed).toEqual(['my-dev']);
    });

    it('searches the other contexts by UID when the cluster has another address here', async () => {
        const skipped: string[][] = [];
        const res = await resolveContext({ context: 'k3s', server: 'https://k3s.example.internal:6443', uid: UID }, {
            contexts: CONTEXTS,
            clusterUid: async (n: string) => uids[n] ?? '',
            searchAll: async (uid: string, skip: string[]) => { skipped.push(skip); return uid === UID ? 'my-dev' : ''; },
        });
        expect(res).toMatchObject({ name: 'my-dev', verified: 'match', weak: false });
        expect(skipped[0]).toEqual(['tunnel']);
    });

    it('prefers a UID found by search over weak evidence, and ignores unknown names', async () => {
        const weak = await resolveContext({ context: 'tunnel', uid: UID }, {
            contexts: CONTEXTS,
            clusterUid: async () => '',
            searchAll: async () => 'my-dev',
        });
        expect(weak).toMatchObject({ name: 'my-dev', verified: 'match' });
        const bogus = await resolveContext({ context: 'nothing', uid: UID }, {
            contexts: CONTEXTS,
            clusterUid: async () => '',
            searchAll: async () => 'not-a-context',
        });
        expect(bogus).toBeNull();
    });

    it('finds the cluster behind another name when the UID matches a lower candidate', async () => {
        const res = await resolveContext({ context: 'dev-1-ovh', server: 'https://dev.example.com', uid: UID }, deps);
        expect(res).toMatchObject({ name: 'my-dev', verified: 'match' });
    });
});
