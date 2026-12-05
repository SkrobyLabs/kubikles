import { describe, expect, it } from 'vitest';
// Node built-ins: this project ships no Node typings, so the imports are untyped here.
// @ts-expect-error untyped Node built-in
import { readFileSync, readdirSync } from 'fs';
// @ts-expect-error untyped Node built-in
import { join, dirname } from 'path';
// @ts-expect-error untyped Node built-in
import { fileURLToPath } from 'url';
import { ALL_MENU_ITEMS } from '../../constants/menuStructure';
import {
    BUILTIN_KINDS,
    REFUSED_VIEWS,
    actionFromLabel,
    actionsForKind,
    crViewId,
    detailTabKey,
    detailTabsForKind,
    isNamespacedView,
    isLinkableView,
    kindForView,
    normalizeKind,
    parseCrView,
    splitCrView,
    storeTypeForView,
    takesContainer,
    viewForKind,
    viewLabel,
} from './kinds';
import { getResourceByKind } from '../../utils/resourceRegistry';

/** Built-in link kinds without a YAML registry entry (utils/resourceRegistry.ts). */
const UNREGISTERED_KINDS: string[] = ['EndpointSlice'];

describe('built-in kinds and views', () => {
    it('name views that the menu has and that a link can carry', () => {
        for (const place of BUILTIN_KINDS) {
            expect(Object.prototype.hasOwnProperty.call(ALL_MENU_ITEMS, place.view), place.view).toBe(true);
            expect(isLinkableView(place.view), place.view).toBe(true);
        }
    });

    it('map each kind to its view and back', () => {
        for (const place of BUILTIN_KINDS) {
            expect(viewForKind(place.kind)).toBe(place.view);
            expect(kindForView(place.view)).toBe(place.kind);
            expect(isNamespacedView(place.view)).toBe(place.namespaced);
            expect(storeTypeForView(place.view)).toBe(place.storeType);
        }
        expect(new Set(BUILTIN_KINDS.map(p => p.kind)).size).toBe(BUILTIN_KINDS.length);
        expect(new Set(BUILTIN_KINDS.map(p => p.view)).size).toBe(BUILTIN_KINDS.length);
    });

    it('decide for every menu item whether a link can name it', () => {
        for (const id of Object.keys(ALL_MENU_ITEMS)) {
            expect(isLinkableView(id) !== REFUSED_VIEWS.has(id), id).toBe(true);
        }
        for (const id of REFUSED_VIEWS) expect(Object.prototype.hasOwnProperty.call(ALL_MENU_ITEMS, id), id).toBe(true);
    });

    it('do not treat object prototype keys as kinds or views', () => {
        for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
            expect(viewForKind(key), key).toBeUndefined();
            expect(kindForView(key), key).toBeUndefined();
            expect(isLinkableView(key), key).toBe(false);
            expect(storeTypeForView(key), key).toBeUndefined();
            expect(isNamespacedView(key), key).toBe(false);
            expect(viewLabel(key), key).toBe(key);
        }
    });

    it('give views human labels', () => {
        expect(viewLabel('pvcs')).toBe('PVCs');
        expect(viewLabel('pods')).toBe('Pods');
        expect(viewLabel('metrics-overview')).toBe('Metrics Overview');
        expect(viewLabel('helmrepos')).toBe('Helm Chart Sources');
        expect(viewLabel('crds')).toBe('Custom Resource Definitions');
        expect(viewLabel('cr:cert-manager.io:v1:certificates:Certificate:true')).toBe('Certificate list');
        expect(viewLabel(undefined)).toBe('Current view');
    });
});

describe('custom resource views', () => {
    const REAL = [
        'cr:cert-manager.io:v1:certificates:Certificate:true',
        'cr:cert-manager.io:v1:clusterissuers:ClusterIssuer:false',
        'cr:monitoring.coreos.com:v1:servicemonitors:ServiceMonitor:true',
        'cr:apiextensions.crossplane.io:v1:compositeresourcedefinitions:CompositeResourceDefinition:false',
        'cr:snapshot.storage.k8s.io:v1:volumesnapshots:VolumeSnapshot:true',
        'cr:kafka.strimzi.io:v1beta2:kafkas:Kafka:true',
        'cr:batch.volcano.sh:v1alpha1:jobs:Job:true',
    ];

    it('accepts real view ids and builds them back', () => {
        for (const view of REAL) {
            const info = parseCrView(view);
            expect(info, view).toBeDefined();
            expect(crViewId(info!)).toBe(view);
            expect(isLinkableView(view)).toBe(true);
        }
        expect(parseCrView(REAL[0])).toEqual({ group: 'cert-manager.io', version: 'v1', plural: 'certificates', kind: 'Certificate', namespaced: true });
        expect(storeTypeForView(REAL[0])).toBe('crd:cert-manager.io/v1/certificates');
        expect(kindForView(REAL[0])).toBe('Certificate');
        expect(isNamespacedView(REAL[0])).toBe(true);
        expect(isNamespacedView(REAL[1])).toBe(false);
    });

    it('rejects coordinates that are not DNS names', () => {
        const BAD = [
            'cr:..:api:v1:Kind:false',
            'cr:..:v1:secrets:Secret:true',
            'cr::v1:secrets:Secret:true',
            'cr:a..b:v1:x:X:true',
            'cr:.example.com:v1:widgets:Widget:true',
            'cr:example.com.:v1:widgets:Widget:true',
            'cr:Example.com:v1:widgets:Widget:true',
            'cr:example.com:v1:Widgets:Widget:true',
            'cr:example.com:V1:widgets:Widget:true',
            'cr:example.com/../core:v1:widgets:Widget:true',
            'cr:example.com:v1/..:widgets:Widget:true',
            'cr:example.com:v1:widgets/../secrets:Widget:true',
            'cr:example.com:v1:widgets%2F..%2Fsecrets:Widget:true',
            'cr:ex%2Eample.com:v1:widgets:Widget:true',
            'cr:example.com:v1:..:Widget:true',
            'cr:example.com:v1:-widgets:Widget:true',
            'cr:example.com::widgets:Widget:true',
            'cr:example.com:v1::Widget:true',
            `cr:${'a'.repeat(64)}.com:v1:widgets:Widget:true`,
            `cr:${Array.from({ length: 4 }, () => 'a'.repeat(63)).join('.')}:v1:widgets:Widget:true`,
            `cr:example.com:v1:${'w'.repeat(64)}:Widget:true`,
            'cr:example.com:v1:widgets:1Widget:true',
            'cr:example.com:v1:widgets:Wid-get:true',
            'cr:example.com:v1:widgets::true',
            'cr:example.com:v1:widgets:Widget:yes',
            'cr:example.com:v1:widgets:Widget',
            'cr:example.com:v1:widgets:Widget:true:extra',
            'cr:example.com:v1:wid gets:Widget:true',
            'pods:extra',
        ];
        for (const view of BAD) {
            expect(parseCrView(view), view).toBeUndefined();
            expect(isLinkableView(view), view).toBe(false);
            expect(storeTypeForView(view), view).toBeUndefined();
        }
    });
});

describe('actions and details sub-tabs', () => {
    it('give each kind its tab actions', () => {
        expect(actionsForKind('Pod')).toEqual(['details', 'edit', 'deps', 'logs', 'shell', 'files']);
        // The hooks of Node, Namespace, Event and StorageClass register no dependency opener.
        expect(actionsForKind('Node')).toEqual(['details', 'edit', 'shell']);
        expect(actionsForKind('Namespace')).toEqual(['details', 'edit']);
        expect(actionsForKind('Event')).toEqual(['details', 'edit']);
        expect(actionsForKind('StorageClass')).toEqual(['details', 'edit']);
        for (const kind of ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob']) {
            expect(actionsForKind(kind)).toEqual(['details', 'edit', 'deps', 'logs']);
        }
        // A Secret link never opens an editor (the values); kinds without a details panel have no details.
        expect(actionsForKind('Secret')).toEqual(['deps']);
        expect(actionsForKind('ConfigMap')).toEqual(['edit', 'deps']);
        expect(actionsForKind('IngressClass')).toEqual(['edit']);
        expect(actionsForKind('CustomResourceDefinition')).toEqual(['edit']);
        expect(actionsForKind('Job', 'cr:batch.volcano.sh:v1alpha1:jobs:Job:true')).toEqual(['details', 'edit']);
        expect(actionsForKind('__proto__')).toEqual([]);
        expect(actionsForKind(undefined)).toEqual([]);
    });

    it('take a container only for pod logs, shell and files', () => {
        expect(takesContainer('Pod', 'logs')).toBe(true);
        expect(takesContainer('Pod', 'shell')).toBe(true);
        expect(takesContainer('Pod', 'files')).toBe(true);
        expect(takesContainer('Pod', 'details')).toBe(false);
        expect(takesContainer('Deployment', 'logs')).toBe(false);
        expect(takesContainer('Pod', 'logs', 'cr:example.com:v1:pods:Pod:true')).toBe(false);
    });

    it('name only the actions that the hooks of the kind register an opener for', () => {
        const src = join(dirname(fileURLToPath(import.meta.url)), '../..');
        const files: string[] = (readdirSync(src, { recursive: true }) as string[])
            .filter((f: string) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
            .map((f: string) => readFileSync(join(src, f), 'utf-8'));
        const registered = new Map<string, Set<string>>();
        const add = (kind: string | undefined, action: string) => {
            if (!kind) return;
            if (!registered.has(kind)) registered.set(kind, new Set());
            registered.get(kind)?.add(action);
        };
        for (const text of files) {
            // useBaseResourceActions registers details and edit, and deps unless hasDependencies is false.
            for (const m of text.matchAll(/useBaseResourceActions(?:<[^>]*>)?\(\{([\s\S]*?)\}\)/g)) {
                const label = /resourceLabel: *'([^']+)'/.exec(m[1])?.[1];
                const kind = normalizeKind(label);
                add(kind, 'details');
                add(kind, 'edit');
                if (!/hasDependencies: *false/.test(m[1])) add(kind, 'deps');
            }
            for (const m of text.matchAll(/useLinkOpener\(viewForKind\('([A-Za-z]+)'\), '([a-z]+)'/g)) add(m[1], m[2]);
        }
        for (const k of BUILTIN_KINDS) {
            const missing = actionsForKind(k.kind).filter(a => !registered.get(k.kind)?.has(a));
            expect(missing, k.kind).toEqual([]);
        }
        // Custom resources: useCustomResourceActions registers its openers by view.
        const cr = files.find((t: string) => t.includes('export function useCustomResourceActions') || t.includes('export const useCustomResourceActions')) ?? '';
        const crActions = [...cr.matchAll(/useLinkOpener\(linkView, '([a-z]+)'/g)].map((m: RegExpMatchArray) => m[1]);
        expect(crActions.length).toBeGreaterThan(0);
        for (const a of actionsForKind('Widget', 'cr:example.com:v1:widgets:Widget:true')) expect(crActions, a).toContain(a);
    });

    it('agree with the resource registry on every kind both know', () => {
        const unknown: string[] = [];
        for (const k of BUILTIN_KINDS) {
            const def = getResourceByKind(k.kind);
            if (!def) {
                unknown.push(k.kind);
                continue;
            }
            expect(def.namespaced, k.kind).toBe(k.namespaced);
        }
        // Kinds the YAML registry does not edit; a new one here needs a look at both tables.
        expect(unknown.sort()).toEqual(UNREGISTERED_KINDS);
    });

    it('split a custom resource view id for routing and check it for links', () => {
        const id = 'cr:example.com:v1:widgets:Widget:true';
        expect(splitCrView(id)).toEqual({ group: 'example.com', version: 'v1', plural: 'widgets', kind: 'Widget', namespaced: true });
        expect(parseCrView(id)).toEqual(splitCrView(id));
        // A Kind with a hyphen is valid in Kubernetes: the app routes it, a link cannot name it.
        const odd = 'cr:example.com:v1:widgets:My-Widget:false';
        expect(splitCrView(odd)?.kind).toBe('My-Widget');
        expect(parseCrView(odd)).toBeUndefined();
        expect(splitCrView('cr:a:b')).toBeUndefined();
        expect(splitCrView('pods')).toBeUndefined();
    });

    it('list the sub-tab ids that the details panels define', () => {
        const here = dirname(fileURLToPath(import.meta.url));
        const panels: Record<string, string> = {
            Pod: 'PodDetails', Deployment: 'DeploymentDetails', StatefulSet: 'StatefulSetDetails', DaemonSet: 'DaemonSetDetails',
            ReplicaSet: 'ReplicaSetDetails', Job: 'JobDetails', CronJob: 'CronJobDetails', Node: 'NodeDetails',
            Namespace: 'NamespaceDetails',
        };
        const tabsIn = (file: string): string[] => {
            const src: string = readFileSync(join(here, `../../components/shared/${file}.tsx`), 'utf-8');
            return [...src.matchAll(/^const TAB_[A-Z_]+ = '([a-z]+)';/gm)].map((m: RegExpMatchArray) => m[1]);
        };
        for (const [kind, file] of Object.entries(panels)) {
            expect([...detailTabsForKind(kind)].sort(), kind).toEqual(tabsIn(file).sort());
        }
        const cr = 'cr:example.com:v1:widgets:Widget:true';
        expect([...detailTabsForKind('Widget', cr)].sort()).toEqual(tabsIn('CustomResourceDetails').sort());
        expect(detailTabsForKind('Secret')).toEqual([]);
        // ConfigMapDetails is not rendered anywhere: a ConfigMap row opens the key-value editor.
        expect(detailTabsForKind('ConfigMap')).toEqual([]);
        expect(detailTabsForKind('__proto__')).toEqual([]);
    });

    it('know the detail tab keys and tab labels', () => {
        expect(detailTabKey('Pod', 'pods')).toBe('pod');
        expect(detailTabKey('Widget', 'cr:example.com:v1:widgets:Widget:true')).toBe('customresource');
        expect(normalizeKind('Network Policy')).toBe('NetworkPolicy');
        expect(normalizeKind('bad-kind')).toBeUndefined();
        expect(actionFromLabel('Edit')).toBe('edit');
        expect(actionFromLabel('Deps')).toBe('deps');
        expect(actionFromLabel('Other')).toBeUndefined();
    });
});

describe('kindForResourceType', () => {
    it('maps the type words of tabs and AI links to built-in kinds', async () => {
        const { kindForResourceType } = await import('./kinds');
        expect(kindForResourceType('pod')).toBe('Pod');
        expect(kindForResourceType('Deployment')).toBe('Deployment');
        expect(kindForResourceType('deployments')).toBe('Deployment');
        expect(kindForResourceType('certificate')).toBeUndefined();
        expect(kindForResourceType('constructor')).toBeUndefined();
        expect(kindForResourceType(undefined)).toBeUndefined();
    });
});

