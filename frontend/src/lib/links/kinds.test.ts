import { describe, expect, it } from 'vitest';
// Node built-ins: this project ships no Node typings, so the imports are untyped here.
// @ts-expect-error untyped Node built-in
import { readFileSync } from 'fs';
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
    isShareableView,
    kindForView,
    normalizeKind,
    parseCrView,
    storeTypeForView,
    takesContainer,
    viewForKind,
    viewLabel,
} from './kinds';

describe('built-in kinds and views', () => {
    it('name views that the menu has and that a link can carry', () => {
        for (const place of BUILTIN_KINDS) {
            expect(Object.prototype.hasOwnProperty.call(ALL_MENU_ITEMS, place.view), place.view).toBe(true);
            expect(isShareableView(place.view), place.view).toBe(true);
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
            expect(isShareableView(id) !== REFUSED_VIEWS.has(id), id).toBe(true);
        }
        for (const id of REFUSED_VIEWS) expect(Object.prototype.hasOwnProperty.call(ALL_MENU_ITEMS, id), id).toBe(true);
    });

    it('do not treat object prototype keys as kinds or views', () => {
        for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
            expect(viewForKind(key), key).toBeUndefined();
            expect(kindForView(key), key).toBeUndefined();
            expect(isShareableView(key), key).toBe(false);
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
            expect(isShareableView(view)).toBe(true);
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
            expect(isShareableView(view), view).toBe(false);
            expect(storeTypeForView(view), view).toBeUndefined();
        }
    });
});

describe('actions and details sub-tabs', () => {
    it('give each kind its tab actions', () => {
        expect(actionsForKind('Pod')).toEqual(['details', 'edit', 'deps', 'logs', 'shell', 'files']);
        expect(actionsForKind('Node')).toEqual(['details', 'edit', 'deps', 'shell']);
        for (const kind of ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob']) {
            expect(actionsForKind(kind)).toEqual(['details', 'edit', 'deps', 'logs']);
        }
        expect(actionsForKind('Secret')).toEqual(['details', 'edit', 'deps']);
        expect(actionsForKind('Job', 'cr:batch.volcano.sh:v1alpha1:jobs:Job:true')).toEqual(['details', 'edit', 'deps']);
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

    it('list the sub-tab ids that the details panels define', () => {
        const here = dirname(fileURLToPath(import.meta.url));
        const panels: Record<string, string> = {
            Pod: 'PodDetails', Deployment: 'DeploymentDetails', StatefulSet: 'StatefulSetDetails', DaemonSet: 'DaemonSetDetails',
            ReplicaSet: 'ReplicaSetDetails', Job: 'JobDetails', CronJob: 'CronJobDetails', Node: 'NodeDetails',
            Namespace: 'NamespaceDetails', ConfigMap: 'ConfigMapDetails',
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
        expect(detailTabsForKind('__proto__')).toEqual([]);
    });

    it('know the detail tab keys and tab labels', () => {
        expect(detailTabKey('Pod', 'pods')).toBe('pod');
        expect(detailTabKey('Widget', 'cr:example.com:v1:widgets:Widget:true')).toBe('customresource');
        expect(normalizeKind('Network Policy')).toBe('NetworkPolicy');
        expect(normalizeKind('bad-kind')).toBeUndefined();
        expect(actionFromLabel(undefined)).toBe('details');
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

