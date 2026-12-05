import { describe, expect, it } from 'vitest';
// @ts-ignore Node types are not part of the frontend build; vitest runs in Node.
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { decodeBase62, encodeBase62 } from './base62';
import { crc32 } from './crc32';
import { deflateRaw, inflateRaw } from './deflate';
import { describeSquirt, encodeSquirt, parseSquirt, sanitizeSquirt, type Squirt } from './codec';

const CLUSTER = {
    context: 'dev-1-ovh',
    cluster: 'arn:aws:eks:eu-west-1:123456789012:cluster/dev-1',
    server: 'https://ABC123.gr7.eu-west-1.eks.amazonaws.com:443/',
    uid: '3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f',
};

const POD_LOGS: Squirt = {
    target: 'tab',
    cluster: CLUSTER,
    view: 'pods',
    namespaces: ['quix-platform'],
    resource: { kind: 'Pod', namespace: 'quix-platform', name: 'portal-api-7d9f8b6c5-x2kqp', uid: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d' },
    action: 'logs',
    container: 'portal-api',
};

const latin1 = (s: string): Uint8Array => Uint8Array.from(s, c => c.charCodeAt(0));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

function payloadBytes(squirt: string): Uint8Array {
    const m = /_([0-9A-Za-z]+)_END$/.exec(squirt);
    return decodeBase62(m![1]);
}

function bodyText(squirt: string): string {
    const bytes = payloadBytes(squirt);
    const head = bytes.subarray(0, bytes.length - 4);
    const body = head[1] & 1 ? inflateRaw(head.subarray(2)) : head.subarray(2);
    return String.fromCharCode(...body);
}

describe('base62', () => {
    it('round-trips bytes that do not start with zero', () => {
        for (const len of [1, 2, 7, 64, 300]) {
            const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 1) & 0xff || 1);
            bytes[0] = 1;
            expect(decodeBase62(encodeBase62(bytes))).toEqual(bytes);
        }
    });

    it('uses letters and digits only', () => {
        expect(encodeBase62(Uint8Array.from([1, 255, 0, 128, 7]))).toMatch(/^[0-9A-Za-z]+$/);
    });

    it('rejects other characters', () => {
        expect(() => decodeBase62('ab-c')).toThrow();
    });
});

describe('crc32', () => {
    it('matches the zlib reference value', () => {
        expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    });
});

describe('deflate', () => {
    const samples = [
        '',
        'a',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'quix-platform/portal-api-7d9f8b6c5-x2kqp quix-platform portal-api',
        'x'.repeat(1000) + 'y'.repeat(300) + 'xyz'.repeat(200),
        Array.from({ length: 2000 }, (_, i) => String.fromCharCode((i * 7919) % 256)).join(''),
    ];

    it('writes data that zlib reads back', () => {
        for (const s of samples) {
            const input = latin1(s);
            const packed = deflateRaw(input);
            expect(same(new Uint8Array(inflateRawSync(packed)), input)).toBe(true);
        }
    });

    it('reads stored, fixed and dynamic blocks that zlib writes', () => {
        for (const s of samples) {
            const input = latin1(s);
            for (const level of [0, 1, 6, 9]) {
                const packed = new Uint8Array(deflateRawSync(input, { level }));
                expect(same(inflateRaw(packed), input)).toBe(true);
            }
        }
    });

    it('rejects damaged input instead of returning garbage', () => {
        expect(() => inflateRaw(Uint8Array.from([0xff, 0xff, 0xff]))).toThrow();
        expect(() => inflateRaw(Uint8Array.from([]))).toThrow();
    });
});

describe('encodeSquirt / parseSquirt', () => {
    it('round-trips a tab squirt', () => {
        const text = encodeSquirt(POD_LOGS);
        const parsed = parseSquirt(text);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.squirt).toEqual(sanitizeSquirt(POD_LOGS));
        expect(parsed.squirt.cluster.server).toBe('https://abc123.gr7.eu-west-1.eks.amazonaws.com');
    });

    it('has readable start and end markers and only word characters', () => {
        const text = encodeSquirt(POD_LOGS);
        expect(text).toMatch(/^KUBIKLES_LINK_PodLogs_[0-9A-Za-z]+_END$/);
        expect(text).toMatch(/^\w+$/);
    });

    it('labels lists, custom resource lists and contexts', () => {
        expect(encodeSquirt({ target: 'view', cluster: CLUSTER, view: 'metrics-overview' })).toMatch(/^KUBIKLES_LINK_MetricsOverview_/);
        expect(encodeSquirt({ target: 'view', cluster: CLUSTER, view: 'cr:cert-manager.io:v1:certificates:Certificate:true' })).toMatch(/^KUBIKLES_LINK_CertificateList_/);
        expect(encodeSquirt({ target: 'context', cluster: CLUSTER })).toMatch(/^KUBIKLES_LINK_Context_/);
    });

    it('round-trips a list squirt with search, sort and row', () => {
        const squirt: Squirt = {
            target: 'view', cluster: CLUSTER, view: 'deployments', namespaces: ['a', 'b-2'],
            search: 'status:Running name:"api"', sort: { key: 'age', direction: 'desc' },
            resource: { kind: 'Deployment', namespace: 'a', name: 'api' },
        };
        const parsed = parseSquirt(encodeSquirt(squirt));
        expect(parsed.ok && parsed.squirt).toEqual(sanitizeSquirt(squirt));
        expect(parsed.ok && parsed.squirt.search).toBe(squirt.search);
    });

    it('finds the squirt inside a chat message, also when the app broke the line', () => {
        const text = encodeSquirt(POD_LOGS);
        expect(parseSquirt(`look at this: ${text} thanks`).ok).toBe(true);
        const broken = `${text.slice(0, 40)}\n${text.slice(40, 90)} ${text.slice(90)}`;
        expect(parseSquirt(broken).ok).toBe(true);
    });

    it('says when the squirt was cut off', () => {
        const text = encodeSquirt(POD_LOGS);
        const cut = parseSquirt(text.slice(0, text.length - 12));
        expect(cut).toMatchObject({ ok: false, reason: 'incomplete' });
        const noEnd = parseSquirt(text.slice(0, text.length - 4));
        expect(noEnd).toMatchObject({ ok: false, reason: 'incomplete' });
    });

    it('detects a damaged payload through the checksum', () => {
        const text = encodeSquirt(POD_LOGS);
        const i = text.indexOf('_', 'KUBIKLES_LINK_PodLogs'.length) + 10;
        const flipped = text.slice(0, i) + (text[i] === 'a' ? 'b' : 'a') + text.slice(i + 1);
        expect(parseSquirt(flipped)).toMatchObject({ ok: false, reason: 'corrupt' });
    });

    it('reports nothing for unrelated text', () => {
        expect(parseSquirt('hello')).toMatchObject({ ok: false, reason: 'none' });
        expect(parseSquirt('')).toMatchObject({ ok: false, reason: 'none' });
        expect(parseSquirt(null)).toMatchObject({ ok: false, reason: 'none' });
    });

    it('stays short for a typical pod logs link', () => {
        expect(encodeSquirt(POD_LOGS).length).toBeLessThan(330);
    });
});

describe('secrets never enter a squirt', () => {
    const TOKEN = 'eyJhbGciOiJSUzI1NiIsImtpZCI6IkJhZFNlY3JldCJ9.c2VjcmV0LXZhbHVl.c2lnbmF0dXJl';

    it('drops fields that are not part of the format', () => {
        const hostile: any = {
            ...POD_LOGS,
            data: { password: TOKEN },
            resource: { ...POD_LOGS.resource, data: { token: TOKEN }, stringData: { a: TOKEN } },
            cluster: { ...CLUSTER, token: TOKEN, clientKey: TOKEN },
            yaml: `apiVersion: v1\ndata:\n  token: ${TOKEN}`,
        };
        const text = encodeSquirt(hostile);
        expect(text).not.toContain(TOKEN);
        expect(bodyText(text)).not.toContain('eyJhbGci');
        const parsed = parseSquirt(text);
        expect(parsed.ok && JSON.stringify(parsed.squirt)).not.toContain('eyJhbGci');
    });

    it('rejects values that are not identities in identity fields', () => {
        const hostile: Squirt = {
            target: 'tab',
            cluster: { context: 'c' },
            resource: { kind: 'Secret', namespace: 'default', name: `token=${TOKEN}`, uid: TOKEN },
            action: 'details',
            container: 'has spaces and = signs',
            detailTab: 'x'.repeat(100),
        };
        const clean = sanitizeSquirt(hostile);
        expect(clean.resource).toBeUndefined();
        expect(clean.container).toBeUndefined();
        expect(clean.detailTab).toBeUndefined();
    });

    it('strips credentials, query and fragment from the server URL', () => {
        const clean = sanitizeSquirt({
            target: 'context',
            cluster: { context: 'c', server: `https://admin:${TOKEN}@k8s.example.com:6443/k8s/clusters/c-x?token=${TOKEN}#frag` },
        });
        expect(clean.cluster.server).toBe('https://k8s.example.com:6443/k8s/clusters/c-x');
    });

    it('keeps a Secret identity but nothing of its content', () => {
        const secretTab: any = {
            target: 'tab', cluster: CLUSTER, view: 'secrets',
            resource: { kind: 'Secret', namespace: 'prod', name: 'db-credentials', data: { password: 'hunter2' } },
            action: 'details',
        };
        const text = encodeSquirt(secretTab);
        expect(bodyText(text)).not.toContain('hunter2');
        const parsed = parseSquirt(text);
        expect(parsed.ok && parsed.squirt.resource).toEqual({ kind: 'Secret', namespace: 'prod', name: 'db-credentials' });
    });
});

describe('describeSquirt', () => {
    it('names the object, the view of it and the context', () => {
        expect(describeSquirt(sanitizeSquirt(POD_LOGS))).toBe('Pod quix-platform/portal-api-7d9f8b6c5-x2kqp: logs (container portal-api) on dev-1-ovh');
        expect(describeSquirt({ target: 'view', cluster: CLUSTER, view: 'pods', namespaces: ['a', 'b'] })).toBe('Pods list in 2 namespaces on dev-1-ovh');
        expect(describeSquirt({ target: 'view', cluster: CLUSTER, view: 'pods', resource: { kind: 'Pod', namespace: 'a', name: 'p' } })).toBe('Pods list at a/p on dev-1-ovh');
        expect(describeSquirt({ target: 'view', cluster: CLUSTER, view: 'cr:play.test:v1:widgets:Widget:true' })).toBe('Widget list on dev-1-ovh');
        expect(describeSquirt({ target: 'context', cluster: CLUSTER })).toBe('Context dev-1-ovh');
    });
});
