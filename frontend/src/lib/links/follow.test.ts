import { describe, expect, it } from 'vitest';
import { followLink, type CancelReason, type FollowPorts } from './follow';
import type { LinkSpec } from './codec';
import type { LinkContextInfo } from './match';
import type { FocusOutcome } from './listFocus';
import type { LinkIntent, Opener } from './openers';

const UID = '3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f';
const SERVER = 'aaaaaaaaaaaaaaaaaaaaaaaa';

interface World {
    contexts: LinkContextInfo[];
    uids: Record<string, string>;
    current: string;
    ready: string;
    error: string | null;
    view: string;
    namespaces: string[];
    switchError?: string;
    /** The context the backend lands in when a switch succeeds (for a user who switches meanwhile). */
    switchLandsIn?: string;
    /** React renders after switchContext resolves: until then the UI state shows the old context. */
    renderLagMs: number;
    readyAfterMs: number;
    objects: Record<string, unknown>;
    fetchError?: string;
    mounted: boolean;
    openers: Record<string, Opener>;
    focus?: FocusOutcome;
    opened: Array<{ object: unknown; intent: LinkIntent | null; key: string }>;
    detailTabs: Record<string, string>;
    progress: string[];
    t: number;
    serverMode: boolean;
    known: string[];
}

function world(over: Partial<World> = {}): World {
    return {
        contexts: [{ name: 'home', serverKey: 'cccccccccccccccccccccccc', current: true }, { name: 'work-prod', serverKey: SERVER }],
        uids: { 'work-prod': UID },
        current: 'home',
        ready: 'home',
        error: null,
        view: 'deployments',
        namespaces: ['default'],
        renderLagMs: 50,
        readyAfterMs: 300,
        objects: {},
        mounted: true,
        openers: {},
        opened: [],
        detailTabs: {},
        progress: [],
        t: 0,
        serverMode: false,
        known: ['default', 'web', 'jobs'],
        ...over,
    };
}

function ports(w: World): FollowPorts {
    let switchedAt = -1;
    // The UI state before the last switch, shown until the render.
    let shown: { current: string; ready: string; error: string | null } | null = null;
    const old = () => (shown && w.t - switchedAt < w.renderLagMs ? shown : null);
    return {
        linkContexts: async () => w.contexts,
        probe: async name => w.uids[name] ?? '',
        search: async () => ({ context: '', probed: 0, skippedInteractive: 0, notProbed: 0, timedOut: false }),
        currentContext: () => old()?.current ?? w.current,
        readyContext: () => old()?.ready ?? (switchedAt >= 0 && w.t - switchedAt < w.readyAfterMs ? '' : w.ready),
        connectionError: () => (old() ? old()!.error : w.error),
        switchContext: async name => {
            if (w.switchError) return { ok: false, error: w.switchError };
            shown = { current: w.current, ready: w.ready, error: w.error };
            w.current = w.switchLandsIn ?? name;
            w.ready = w.current;
            w.error = null;
            switchedAt = w.t;
            return { ok: true };
        },
        activeView: () => w.view,
        viewAvailable: () => true,
        pluginActive: () => true,
        setActiveView: v => { w.view = v; },
        setNamespaces: next => { w.namespaces = typeof next === 'function' ? next(w.namespaces) : next; },
        availableNamespaces: () => w.known,
        selectedNamespaces: () => w.namespaces,
        focusList: async () => w.focus ?? { found: true },
        mountedList: () => (w.mounted ? { view: w.view, context: w.current } : null),
        getOpener: (view, action) => w.openers[`${view}|${action}`],
        fetchObject: async ref => {
            if (w.fetchError) throw new Error(w.fetchError);
            const found = w.objects[`${ref.namespace}/${ref.name}${ref.uid ? `@${ref.uid}` : ''}`];
            if (found) return found;
            if (ref.uid && w.objects[`${ref.namespace}/${ref.name}`]) throw new Error('object not found: replaced by a newer object with the same name');
            throw new Error('object not found');
        },
        setDetailTab: (key, tab) => { w.detailTabs[key] = tab; },
        open: async (opener, object, intent, key) => {
            opener(object);
            w.opened.push({ object, intent, key });
        },
        describe: link => `${link.resource?.kind} ${link.resource?.name}`,
        viewName: view => `${view} list`,
        actionName: action => action,
        progress: text => { w.progress.push(text); },
        log: () => {},
        sleep: async ms => { w.t += ms; },
        now: () => w.t,
        serverMode: w.serverMode,
    };
}

const never = (): CancelReason | null => null;

const podLogs: LinkSpec = {
    target: 'tab',
    cluster: { context: 'prod', serverKey: SERVER, uid: UID },
    view: 'pods',
    resource: { kind: 'Pod', namespace: 'web', name: 'api-0', uid: '11111111-2222-4333-8444-555555555555' },
    action: 'logs',
    container: 'app',
};

describe('followLink', () => {
    it('rejects inactive Pod Files without switching context or blocking pod logs', async () => {
        const w = world({ objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': { kind: 'Pod' } } });
        const p = ports(w);
        p.pluginActive = id => id !== 'pod-files';
        const result = await followLink({ ...podLogs, action: 'files' }, p, never);
        expect(result).toMatchObject({ status: 'failed', changed: false });
        expect(result.message).toContain('Pod Files is inactive');
        expect(w.current).toBe('home');
        w.openers['pods|logs'] = () => {};
        expect((await followLink(podLogs, p, never)).status).toBe('opened');
    });

    it('rejects an inactive page before looking up the cluster', async () => {
        const w = world({});
        const p = ports(w);
        p.viewAvailable = view => view !== 'helmrepos';
        let lookedUp = false;
        p.linkContexts = async () => { lookedUp = true; return []; };
        const result = await followLink({ target: 'view', cluster: podLogs.cluster, view: 'helmrepos' }, p, never);
        expect(result.changed).toBe(false);
        expect(result.message).toContain('inactive');
        expect(lookedUp).toBe(false);
    });

    it('rechecks availability after resolving the cluster and before switching', async () => {
        const w = world({});
        const p = ports(w);
        let active = true;
        p.viewAvailable = () => active;
        p.linkContexts = async () => { active = false; return w.contexts; };
        const result = await followLink({ target: 'view', cluster: podLogs.cluster, view: 'helmrepos' }, p, never);
        expect(result).toMatchObject({ status: 'failed', changed: false, title: 'View unavailable' });
        expect(w.current).toBe('home');
    });

    it('switches context, waits until it is ready, and opens the tab with the container', async () => {
        const w = world({ objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': { kind: 'Pod' } } });
        w.openers['pods|logs'] = () => {};
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'opened', changed: true });
        expect(w.current).toBe('work-prod');
        expect(w.view).toBe('pods');
        expect(w.namespaces).toEqual(['default', 'web']);
        expect(w.opened).toEqual([{ object: { kind: 'Pod' }, intent: { container: 'app', confirm: false, context: 'work-prod' }, key: 'work-prod|logs|web/api-0' }]);
        expect(w.t).toBeGreaterThanOrEqual(300);
        expect(res.message).toContain('your context "work-prod"');
    });

    it('lets the row take the focus for a row link only, and names a search the list cleared', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': {} } });
        const asked: Array<[boolean | undefined, boolean | undefined]> = [];
        const p = ports(w);
        let outcome: FocusOutcome = { found: true, clearedSearch: 'nginx' };
        p.focusList = async request => {
            asked.push([request.takeFocus, request.mayClearSearch]);
            return outcome;
        };
        const row = await followLink({ ...podLogs, target: 'view', action: undefined, container: undefined }, p, never);
        expect(row.status).toBe('opened');
        expect(row.message).toContain('Kubikles cleared the search "nginx" because it hid the row.');
        // A row that is gone after the search was cleared: the notice still names the search.
        outcome = { found: false, reason: 'missing', clearedSearch: 'nginx' };
        const gone = await followLink({ ...podLogs, target: 'view', action: undefined, container: undefined }, p, never);
        expect(gone.status).toBe('failed');
        expect(gone.message).toContain('Kubikles cleared the search "nginx"');
        w.openers['pods|logs'] = () => {};
        await followLink(podLogs, p, never);
        // The row link asks for the focus and may clear the search; the tab link does neither.
        expect(asked).toEqual([[true, true], [true, true], [undefined, undefined]]);
    });

    it('counts a details sub-tab as a change, so the notice offers to go back', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', view: 'pods', namespaces: ['web'], objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': {} } });
        w.openers['pods|details'] = () => {};
        const res = await followLink({ ...podLogs, action: 'details', container: undefined, detailTab: 'events' }, ports(w), never);
        expect(res).toMatchObject({ status: 'opened', changed: true });
        expect(w.detailTabs).toEqual({ pod: 'events' });
    });

    it('reports a failed switch at once and says nothing changed', async () => {
        const w = world({ switchError: 'cluster "x" not in kubeconfig' });
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', type: 'error', title: 'Could not switch context', changed: false });
        expect(res.message).toContain('cluster "x" not in kubeconfig');
        expect(w.t).toBe(0);
        expect(w.view).toBe('deployments');
    });

    it('stops when the user switches to another context meanwhile', async () => {
        const w = world({ switchLandsIn: 'staging' });
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Kubikles link not opened' });
        expect(res.message).toContain('The context changed to "staging"');
        // Back to the first context: the UI state never shows the switch, so the connect time runs out first.
        const back = world({ switchLandsIn: 'home' });
        const r2 = await followLink(podLogs, ports(back), never);
        expect(r2.message).toContain('The context changed to "home"');
    });

    it('does not take the old UI state before the render for a context change or a connection error', async () => {
        const w = world({ error: 'home: connection refused', renderLagMs: 250, objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': { kind: 'Pod' } } });
        w.openers['pods|logs'] = () => {};
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'opened', title: 'Kubikles link opened' });
        expect(w.opened).toHaveLength(1);
    });

    it('reports a connection error of the new context', async () => {
        const w = world();
        const p = ports(w);
        const switchContext = p.switchContext;
        p.switchContext = async name => {
            const r = await switchContext(name);
            w.error = 'Unauthorized';
            return r;
        };
        const res = await followLink(podLogs, p, never);
        expect(res).toMatchObject({ status: 'failed', title: 'Could not connect' });
        expect(res.message).toContain('Unauthorized');
    });

    it('changes nothing when the object is gone', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod' });
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Pod not found', changed: false });
        expect(w.view).toBe('deployments');
        expect(w.namespaces).toEqual(['default']);
    });

    it('names access errors as such, not as "not found"', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', fetchError: 'pods "api-0" is forbidden: User cannot get resource' });
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ title: 'No access' });
    });

    it('opens a recreated object for logs, with a note', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', objects: { 'web/api-0': { kind: 'Pod', v: 2 } } });
        w.openers['pods|logs'] = () => {};
        const res = await followLink(podLogs, ports(w), never);
        expect(res.status).toBe('opened');
        expect(res.message).toContain('created again');
    });

    it('does not open a recreated object for a shell, and offers the current one', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', objects: { 'web/api-0': { kind: 'Pod', v: 2 } } });
        w.openers['pods|shell'] = () => {};
        const res = await followLink({ ...podLogs, action: 'shell' }, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Pod was recreated' });
        expect(res.openCurrent?.resource?.uid).toBeUndefined();
        expect(w.opened).toEqual([]);
    });

    it('asks a shell tab to wait for a click', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': {} } });
        w.openers['pods|shell'] = () => {};
        await followLink({ ...podLogs, action: 'shell' }, ports(w), never);
        expect(w.opened[0].intent).toEqual({ container: 'app', confirm: true, context: 'work-prod' });
    });

    it('waits for the target view to mount, not for the old one', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', mounted: false, objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': {} } });
        w.openers['pods|logs'] = () => {};
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Could not open the tab' });
        expect(res.message).toContain('did not load in time');
    });

    it('says when a mounted view has no opener for the action', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': {} } });
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Link not supported' });
    });

    it('opens details through the details opener and applies the sub-tab', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': {} } });
        let opened = 0;
        w.openers['pods|details'] = () => { opened++; };
        const res = await followLink({ ...podLogs, action: 'details', container: undefined, detailTab: 'events' }, ports(w), never);
        expect(res.status).toBe('opened');
        expect(opened).toBe(1);
        expect(w.detailTabs).toEqual({ pod: 'events' });
    });

    it('reports an opener that throws', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': {} } });
        w.openers['pods|logs'] = () => { throw new Error('boom'); };
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Could not open the tab' });
    });

    it('stops at the next check when cancelled, and at the deadline with its own message', async () => {
        const w = world();
        let reason: CancelReason | null = null;
        const p = ports(w);
        const probe = p.probe;
        p.probe = async (n, e) => { reason = 'user'; return probe(n, e); };
        expect(await followLink(podLogs, p, () => reason)).toMatchObject({ status: 'cancelled', message: 'You stopped opening the link.' });
        const w2 = world({ readyAfterMs: 10_000 });
        const p2 = ports(w2);
        const res = await followLink(podLogs, p2, () => (w2.t > 1000 ? 'deadline' : null));
        expect(res).toMatchObject({ status: 'cancelled', changed: true });
        expect(res.message).toContain('too long');
    });

    it('opens a view at a row with the namespaces of the link', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod' });
        const res = await followLink({
            target: 'view', cluster: podLogs.cluster, view: 'pods', namespaces: ['web', 'jobs'],
            resource: { kind: 'Pod', namespace: 'web', name: 'api-0' },
        }, ports(w), never);
        expect(res).toMatchObject({ status: 'opened' });
        expect(w.namespaces).toEqual(['web', 'jobs']);
        expect(w.view).toBe('pods');
    });

    it('leaves out namespaces that do not exist here', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod' });
        await followLink({
            target: 'view', cluster: podLogs.cluster, view: 'pods', namespaces: ['web', 'gone'],
            resource: { kind: 'Pod', namespace: 'gone', name: 'x' },
        }, ports(w), never);
        expect(w.namespaces).toEqual(['web']);
    });

    it('notes a row that was created again', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', focus: { found: true, recreated: true } });
        const res = await followLink({ target: 'view', cluster: podLogs.cluster, view: 'pods', resource: { kind: 'Pod', name: 'api-0', namespace: 'web', uid: UID } }, ports(w), never);
        expect(res.message).toContain('created again');
    });

    it('explains a row that a filter hides', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', focus: { found: false, reason: 'hidden', detail: 'a column filter' } });
        const res = await followLink({ target: 'view', cluster: podLogs.cluster, view: 'pods', resource: { kind: 'Pod', name: 'api-0', namespace: 'web' } }, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Row not found', changed: true });
        expect(res.message).toContain('a column filter hides it');
    });

    it('keeps the current view for a context link, except a custom resource view', async () => {
        const w = world({ view: 'nodes' });
        expect(await followLink({ target: 'context', cluster: podLogs.cluster }, ports(w), never)).toMatchObject({ status: 'opened' });
        expect(w.view).toBe('nodes');
        const w2 = world({ view: 'cr:example.com:v1:widgets:Widget:true' });
        await followLink({ target: 'context', cluster: podLogs.cluster }, ports(w2), never);
        expect(w2.view).toBe('pods');
    });

    it('notes that server mode switches every browser', async () => {
        const w = world({ serverMode: true });
        const res = await followLink({ target: 'context', cluster: podLogs.cluster }, ports(w), never);
        expect(res.message).toContain('every connected browser');
    });

    it('explains a cluster that no context reaches', async () => {
        const w = world({ uids: { 'work-prod': '00000000-1111-4222-8333-444444444444' } });
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Cluster not found', changed: false });
        expect(res.message).toContain('"work-prod" reaches another cluster');
    });

    it('says why a private server match without a cluster ID does not open the link', async () => {
        const w = world({ contexts: [{ name: 'home', serverKey: 'cccccccccccccccccccccccc', current: true }, { name: 'onprem', serverKey: SERVER, weakServer: true }] });
        const res = await followLink({ ...podLogs, cluster: { context: 'lab', serverKey: SERVER } }, ports(w), never);
        expect(res).toMatchObject({ status: 'failed', title: 'Cluster not found', changed: false });
        expect(res.message).toContain('can fit more than one cluster');
        expect(res.message).toContain('"onprem" may be it');
        expect(res.message).toContain('read the kube-system namespace');
    });

    it('stops when the user switches context while it waits for the row or the tab, and opens nothing', async () => {
        const w = world({ view: 'deployments' });
        const p = ports(w);
        p.focusList = () => new Promise(() => {});
        const sleep = p.sleep;
        p.sleep = async ms => { await sleep(ms); if (w.t > 1000) w.current = 'home'; };
        const res = await followLink({ ...podLogs, target: 'view', action: undefined, container: undefined }, p, never);
        expect(res).toMatchObject({ status: 'failed', title: 'Kubikles link not opened' });
        expect(res.message).toContain('The context changed to "home"');

        const tab = world({ mounted: false, objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': { ok: 1 } } });
        const q = ports(tab);
        q.sleep = async ms => { tab.t += ms; if (tab.t > 1000) tab.current = 'home'; };
        const before = tab.opened.length;
        const r2 = await followLink(podLogs, q, never);
        expect(r2.message).toContain('The context changed to "home"');
        expect(tab.opened.length).toBe(before);
    });

    it('counts an added namespace as a change, so the result can offer to go back', async () => {
        const w = world({ current: 'work-prod', ready: 'work-prod', view: 'pods', namespaces: ['default'], objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': { ok: 1 } }, openers: { 'pods|logs': () => {} } });
        const res = await followLink(podLogs, ports(w), never);
        expect(res).toMatchObject({ status: 'opened', changed: true });
        expect(w.namespaces).toEqual(['default', 'web']);
        const same = world({ current: 'work-prod', ready: 'work-prod', view: 'pods', namespaces: ['web'], objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': { ok: 1 } }, openers: { 'pods|logs': () => {} } });
        expect(await followLink(podLogs, ports(same), never)).toMatchObject({ status: 'opened', changed: false });
    });

    it('names the context it opened in when the link carries no context name', async () => {
        const w = world({ objects: { 'web/api-0@11111111-2222-4333-8444-555555555555': { ok: 1 } }, openers: { 'pods|logs': () => {} } });
        const res = await followLink({ ...podLogs, cluster: { ...podLogs.cluster, context: '' } }, ports(w), never);
        expect(res).toMatchObject({ status: 'opened' });
        expect(res.message).toContain('in context "work-prod"');
        const row = world();
        const r2 = await followLink({ target: 'view', cluster: { ...podLogs.cluster, context: '' }, view: 'pods', resource: { kind: 'Pod', namespace: 'web', name: 'api-0' } }, ports(row), never);
        expect(r2.message).toContain('in the pods list in context "work-prod"');
    });
});


it('uses the exact local destination without accepting name-only external links', async () => {
    const link: LinkSpec = { target: 'view', view: 'pods', cluster: { context: 'work-prod' } };
    const w = world();
    expect((await followLink(link, ports(w), never)).status).toBe('failed');
    expect(w.current).toBe('home');
    expect((await followLink(link, ports(w), never, 'local')).status).toBe('opened');
    expect(w.current).toBe('work-prod');
    expect((await followLink({ ...link, cluster: { context: 'missing', uid: UID } }, ports(w), never, 'local')).status).toBe('failed');
});
