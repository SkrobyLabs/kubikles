import { describe, expect, it } from 'vitest';
import { decodeBase62, encodeBase62 } from './base62';
import { crc32 } from './crc32';
import { deflateRaw, inflateRaw } from './deflate';
import {
    ACTION_TEXT,
    ACTION_WIRE,
    CRITICAL_TAG,
    FLAG_DEFLATE,
    MAX_BODY_BYTES,
    MAX_CLIPBOARD_CHARS,
    MAX_NAMESPACES,
    MAX_PAYLOAD_CHARS,
    RESERVED_TAGS,
    SORT_WIRE,
    TAG,
    TARGET_WIRE,
    buildLink,
    describeLink,
    encodeLink,
    linkDrops,
    linkLabel,
    parseLink,
    sanitizeLink,
    type LinkSpec,
} from './codec';

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const TOKEN = 'eyJhbGciOiJSUzI1NiIsImtpZCI6IkJhZFNlY3JldCJ9.c2VjcmV0LXZhbHVl.c2lnbmF0dXJl';
const SERVER_KEY = '5c1e9a07d2b84f63a90e1d7c';
const CLUSTER_KEY = 'e04b7f2a91c65d38b2f0a7e4';
const CLUSTER_UID = '3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f';
const POD_UID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const CLUSTER = { context: 'prod-eu', serverKey: SERVER_KEY, clusterKey: CLUSTER_KEY, uid: CLUSTER_UID };

/** A typical pod logs link with every identity field. */
const POD_LOGS: LinkSpec = {
    target: 'tab',
    cluster: CLUSTER,
    view: 'pods',
    resource: { kind: 'Pod', namespace: 'shop', name: 'checkout-api-7d9f8b6c5-x2kqp', uid: POD_UID },
    action: 'logs',
    container: 'checkout-api',
};

/** A pod logs link with keys and UIDs stays below this many characters (it has 207). */
const SHORT_POD_LOGS_LINK_CHARS = 220;

const utf8 = (s: string): number[] => Array.from(new TextEncoder().encode(s));

function varint(n: number): number[] {
    const out: number[] = [];
    while (n >= 0x80) {
        out.push((n & 0x7f) | 0x80);
        n >>>= 7;
    }
    out.push(n);
    return out;
}

/** One body field: tag, length, value. */
function f(tag: number, value: number[] | string): number[] {
    const v = typeof value === 'string' ? utf8(value) : value;
    return [tag, ...varint(v.length), ...v];
}

const TARGET_CONTEXT = f(TAG.target, [TARGET_WIRE.context]);

/** A link text around a frame built by hand. */
function frameText(stored: number[] | Uint8Array, opts: { version?: number; flags?: number; crc?: 'be' | 'le' | 'bad' } = {}): string {
    const head = [opts.version ?? 1, opts.flags ?? 0, ...stored];
    const sum = crc32(Uint8Array.from(head));
    let tail = [sum >>> 24, (sum >>> 16) & 0xff, (sum >>> 8) & 0xff, sum & 0xff];
    if (opts.crc === 'le') tail = tail.reverse();
    if (opts.crc === 'bad') tail[3] ^= 1;
    return `KUBIKLES_LINK_Test_${encodeBase62(Uint8Array.from([...head, ...tail]))}_END`;
}

function payloadOf(text: string): string {
    const m = /_([0-9A-Za-z]+)_END$/.exec(text);
    if (!m) throw new Error(`no payload in ${text}`);
    return m[1];
}

/** The body bytes of a link as Latin-1 text, inflated when the frame says so. */
function bodyText(text: string): string {
    const bytes = decodeBase62(payloadOf(text));
    const stored = bytes.subarray(2, bytes.length - 4);
    const body = bytes[1] & FLAG_DEFLATE ? inflateRaw(stored) : stored;
    return String.fromCharCode(...body);
}

function parsed(text: string): LinkSpec {
    const result = parseLink(text);
    if (!result.ok) throw new Error(`parse failed: ${result.reason}: ${result.message}`);
    return result.link;
}

function failure(text: string): { reason: string; message: string } {
    const result = parseLink(text);
    if (result.ok) throw new Error('parse succeeded, a failure was expected');
    return { reason: result.reason, message: result.message };
}

let seed = 1;
const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
};
/** Code points from CJK Extension B: 4 UTF-8 bytes each, letters, hard to compress. */
const cjk = (n: number): string => Array.from({ length: n }, () => String.fromCodePoint(0x20000 + Math.floor(rnd() * 0xa6d0))).join('');
/** A DNS label of n characters with random content. */
const label = (n: number): string => {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = 'a';
    while (s.length < n - 1) s += chars[Math.floor(rnd() * chars.length)];
    return n > 1 ? `${s}z` : s;
};

// ---------------------------------------------------------------------------------------------
// Golden vectors
// ---------------------------------------------------------------------------------------------

/**
 * Golden vectors. Changing one of these strings breaks every link already shared: a decoder
 * must read each of them to exactly this object, forever. The encoder output is pinned too, so a
 * change of the compressor or the field order shows up here. Regenerate the strings only for
 * an encoder change that keeps every old string readable, and never for a decoder change.
 */
const GOLDEN: Array<{ name: string; text: string; link: LinkSpec }> = [
    {
        name: 'context',
        text: 'KUBIKLES_LINK_Context_WAcbX4evrfbS17n7cxTgT9a_END',
        link: { target: 'context', cluster: { context: 'prod-eu' } },
    },
    {
        name: 'view with row, namespaces and sort',
        text: 'KUBIKLES_LINK_Deployments_GQqaNl0Ux3mXHVnWuwhMFDZg15s75IxEezZOpQFv41uAoy5fxmBP5PIshUpguhJzdo8casuz4tLSsrf4XXfQjiYdA_END',
        link: {
            target: 'view',
            cluster: { context: 'prod-eu' },
            view: 'deployments',
            namespaces: ['shop', 'payments'],
            sort: { key: 'age', direction: 'desc' },
            resource: { kind: 'Deployment', namespace: 'shop', name: 'checkout-api' },
        },
    },
    {
        name: 'tab with pod logs and container',
        text: 'KUBIKLES_LINK_PodLogs_4WAFNyDB1htOaydarGMHCUcwDe2hCqFjeEAWwXdnPMK1e5VSqwlxfCGKQeAhIfWr5WvNo0JyCnHdKioTMpar16wgt7We_END',
        link: {
            target: 'tab',
            cluster: { context: 'prod-eu' },
            view: 'pods',
            resource: { kind: 'Pod', namespace: 'shop', name: 'checkout-api-7d9f8b6c5-x2kqp' },
            action: 'logs',
            container: 'checkout-api',
        },
    },
    {
        name: 'tab with pod details and sub-tab',
        text: 'KUBIKLES_LINK_PodDetails_1Ecp66qHTmKEcgsY1PJrXk3muYZGGMYU95nGrSZA0LPNimFy9K2TsalBT71vO6SyJs0dHqtcmMTE8m08CUabu4DEyGfYJ0q_END',
        link: {
            target: 'tab',
            cluster: { context: 'prod-eu' },
            view: 'pods',
            resource: { kind: 'Pod', namespace: 'shop', name: 'checkout-api-7d9f8b6c5-x2kqp' },
            action: 'details',
            detailTab: 'events',
        },
    },
    {
        name: 'custom resource view',
        text: 'KUBIKLES_LINK_CertificateList_xl8fjRDYLk2DSPSvY35dvT8AvTZKGcCJeX1dqECzWDrOsoFa1dMlwf1SCO2HtsCKzVDy8dg43kDfECDO7KOs4Z_END',
        link: { target: 'view', cluster: { context: 'prod-eu' }, view: 'cr:cert-manager.io:v1:certificates:Certificate:true', namespaces: ['*'] },
    },
    {
        name: 'cluster keys, cluster UID and object UID',
        text: 'KUBIKLES_LINK_NodeShell_IAZ8WdqosfjgGhq2N2FdSpLnvtPlZ8ud1tfC4bV0LFlD3dB7bOtLcANbElQ4s8EjUklf415az5MXzBTHiAzH2ManXs99bLhFpfjj1v57qDjXOFzLD8kbiKACJ2uCk3XdpoaBmpAw_END',
        link: {
            target: 'tab',
            cluster: { context: 'prod-eu', serverKey: SERVER_KEY, clusterKey: CLUSTER_KEY, uid: CLUSTER_UID },
            view: 'nodes',
            resource: { kind: 'Node', name: 'worker-3', uid: POD_UID },
            action: 'shell',
        },
    },
];

describe('golden vectors', () => {
    for (const g of GOLDEN) {
        it(`decodes and encodes: ${g.name}`, () => {
            expect(parsed(g.text)).toEqual(g.link);
            expect(encodeLink(g.link)).toBe(g.text);
            expect(linkDrops(g.link, sanitizeLink(g.link))).toEqual([]);
        });
    }

    it('covers a stored body and a compressed body', () => {
        const flags = GOLDEN.map(g => decodeBase62(payloadOf(g.text))[1]);
        expect(flags).toContain(0);
        expect(flags).toContain(FLAG_DEFLATE);
    });
});

// ---------------------------------------------------------------------------------------------
// Frame
// ---------------------------------------------------------------------------------------------

describe('frame', () => {
    it('reads a minimal frame built by hand', () => {
        expect(parsed(frameText([...f(TAG.context, 'c'), ...TARGET_CONTEXT]))).toEqual({ target: 'context', cluster: { context: 'c' } });
    });

    it('refuses a newer version before it checks the CRC', () => {
        const body = [...f(TAG.context, 'c'), ...TARGET_CONTEXT];
        expect(failure(frameText(body, { version: 2 }))).toMatchObject({ reason: 'newer' });
        expect(failure(frameText(body, { version: 2, crc: 'bad' }))).toMatchObject({ reason: 'newer' });
        expect(failure(frameText(body, { version: 255 }))).toMatchObject({ reason: 'newer' });
    });

    it('refuses an unknown flag bit as newer', () => {
        const body = [...f(TAG.context, 'c'), ...TARGET_CONTEXT];
        for (const flags of [0x02, 0x04, 0x80, 0x03]) {
            expect(failure(frameText(body, { flags }))).toMatchObject({ reason: 'newer' });
        }
    });

    it('checks the CRC over a stored body', () => {
        const g = GOLDEN[3];
        const bytes = decodeBase62(payloadOf(g.text));
        expect(bytes[1]).toBe(0); // stored, not compressed
        expect(parsed(g.text)).toEqual(g.link);
        bytes[12] ^= 0x01;
        const flipped = `KUBIKLES_LINK_PodDetails_${encodeBase62(bytes)}_END`;
        expect(failure(flipped)).toEqual({ reason: 'corrupt', message: expect.stringMatching(/checksum/) });
    });

    it('stores the CRC big-endian over version, flags and the stored (compressed) bytes', () => {
        const body = [...f(TAG.context, 'c'), ...TARGET_CONTEXT];
        expect(parseLink(frameText(body, { crc: 'be' })).ok).toBe(true);
        expect(failure(frameText(body, { crc: 'le' }))).toMatchObject({ reason: 'corrupt', message: expect.stringMatching(/checksum/) });
        const g = GOLDEN[1];
        const bytes = decodeBase62(payloadOf(g.text));
        expect(bytes[1]).toBe(FLAG_DEFLATE);
        const end = bytes.length - 4;
        const stored = ((bytes[end] << 24) | (bytes[end + 1] << 16) | (bytes[end + 2] << 8) | bytes[end + 3]) >>> 0;
        expect(stored).toBe(crc32(bytes.subarray(0, end)));
    });

    it('refuses a frame without room for a CRC', () => {
        expect(failure(`KUBIKLES_LINK_Test_${encodeBase62(Uint8Array.from([1, 0, 0x0f, 1, 1]))}_END`)).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses a payload with a leading zero digit', () => {
        const g = GOLDEN[0];
        expect(failure(g.text.replace('_Context_', '_Context_0'))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses a payload longer than MAX_PAYLOAD_CHARS as damaged, not cut off', () => {
        const long = `KUBIKLES_LINK_Test_1${'a'.repeat(MAX_PAYLOAD_CHARS)}_END`;
        expect(failure(long)).toMatchObject({ reason: 'corrupt', message: expect.stringMatching(/damaged/) });
    });

    it('refuses bytes after the final DEFLATE block', () => {
        const body = Uint8Array.from([...f(TAG.context, 'shop-shop-shop'), ...TARGET_CONTEXT]);
        const packed = Array.from(deflateRaw(body));
        expect(parsed(frameText(packed, { flags: FLAG_DEFLATE }))).toEqual({ target: 'context', cluster: { context: 'shop-shop-shop' } });
        expect(failure(frameText([...packed, 0], { flags: FLAG_DEFLATE }))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses a compressed body larger than MAX_BODY_BYTES', () => {
        const big = [...f(TAG.context, 'c'), ...TARGET_CONTEXT, ...f(0x40, new Array(MAX_BODY_BYTES).fill(7).slice(0, 16000 - 20))];
        const packed = deflateRaw(Uint8Array.from(big));
        expect(packed.length).toBeLessThan(200);
        expect(failure(frameText(packed, { flags: FLAG_DEFLATE }))).toMatchObject({ reason: 'corrupt' });
    });
});

// ---------------------------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------------------------

describe('body: forward compatibility', () => {
    it('refuses an unknown critical tag as newer', () => {
        expect(failure(frameText([...f(TAG.context, 'c'), ...TARGET_CONTEXT, ...f(CRITICAL_TAG, 'x')]))).toMatchObject({ reason: 'newer' });
        expect(failure(frameText([...f(TAG.context, 'c'), ...TARGET_CONTEXT, ...f(0xfe, [])]))).toMatchObject({ reason: 'newer' });
    });

    it('skips an unknown optional tag', () => {
        expect(parsed(frameText([...f(TAG.context, 'c'), ...TARGET_CONTEXT, ...f(0x40, 'later'), ...f(0x7f, [1, 2, 3])]))).toEqual({
            target: 'context',
            cluster: { context: 'c' },
        });
    });

    it('skips the reserved tags and never shows what they hold', () => {
        expect(RESERVED_TAGS.get(0x0d)).toMatch(/search/);
        const body = [...f(TAG.context, 'c'), ...f(0x02, TOKEN), ...f(0x03, `https://${TOKEN}@k8s.example.com`), ...f(0x0d, TOKEN), ...TARGET_CONTEXT];
        const link = parsed(frameText(body));
        expect(link).toEqual({ target: 'context', cluster: { context: 'c' } });
        expect(JSON.stringify(link)).not.toContain('eyJ');
    });

    it('never gives a field a reserved number', () => {
        const used = new Set<number>(Object.values(TAG));
        for (const tag of RESERVED_TAGS.keys()) expect(used.has(tag), `tag ${tag}`).toBe(false);
        expect(used.size).toBe(Object.values(TAG).length);
        for (const tag of used) expect(tag).toBeLessThan(CRITICAL_TAG);
    });

    it('refuses an unknown enum value as newer', () => {
        expect(failure(frameText([...f(TAG.context, 'c'), ...f(TAG.target, [9])]))).toMatchObject({ reason: 'newer' });
        const tab = [...f(TAG.view, 'pods'), ...f(TAG.target, [TARGET_WIRE.tab]), ...f(TAG.resourceNamespace, 's'), ...f(TAG.resourceName, 'p')];
        expect(failure(frameText([...tab, ...f(TAG.action, [99])]))).toMatchObject({ reason: 'newer' });
        expect(failure(frameText([...f(TAG.view, 'pods'), ...f(TAG.target, [TARGET_WIRE.view]), ...f(TAG.sort, [7, ...utf8('age')])]))).toMatchObject({ reason: 'newer' });
    });

    it('refuses a body without a target', () => {
        expect(failure(frameText(f(TAG.context, 'c')))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses a truncated varint and a truncated value', () => {
        expect(failure(frameText([TAG.context, 0x80]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...TARGET_CONTEXT, 0x40, 5, 1, 2]))).toMatchObject({ reason: 'corrupt' });
    });

    it('reads a length that needs two varint bytes', () => {
        const long = 'a'.repeat(200);
        expect(parsed(frameText([...f(TAG.context, long), ...TARGET_CONTEXT])).cluster.context).toBe(long);
    });
});

describe('body: canonical form only', () => {
    const ctx = utf8('c');

    it('refuses a non-minimal varint', () => {
        expect(failure(frameText([TAG.context, 0x81, 0x00, ...ctx, ...TARGET_CONTEXT]))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses a varint longer than the shared limit', () => {
        expect(failure(frameText([TAG.context, 0x81, 0x80, 0x00, ...ctx, ...TARGET_CONTEXT]))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses a repeated tag and tags out of order', () => {
        expect(failure(frameText([...f(TAG.context, 'a'), ...f(TAG.context, 'b'), ...TARGET_CONTEXT]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...TARGET_CONTEXT, ...f(TAG.context, 'c')]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...TARGET_CONTEXT, ...f(0x40, 'x'), ...f(0x40, 'y')]))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses tag 0', () => {
        expect(failure(frameText([...f(0, 'x'), ...TARGET_CONTEXT]))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses fixed fields of the wrong length', () => {
        const bad: number[][] = [
            f(TAG.clusterUid, new Array(15).fill(1)),
            f(TAG.clusterUid, new Array(17).fill(1)),
            f(TAG.serverKey, new Array(11).fill(1)),
            f(TAG.clusterKey, new Array(13).fill(1)),
        ];
        for (const field of bad) expect(failure(frameText([...field, ...TARGET_CONTEXT]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...f(TAG.context, 'c'), ...f(TAG.target, [1, 1])]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...f(TAG.context, 'c'), ...f(TAG.target, [])]))).toMatchObject({ reason: 'corrupt' });
        const tab = [...f(TAG.view, 'pods'), ...f(TAG.target, [TARGET_WIRE.tab]), ...f(TAG.resourceNamespace, 's'), ...f(TAG.resourceName, 'p')];
        expect(failure(frameText([...tab, ...f(TAG.resourceUid, new Array(15).fill(1)), ...f(TAG.action, [1])]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...tab, ...f(TAG.action, [1, 2])]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...f(TAG.view, 'pods'), ...f(TAG.target, [TARGET_WIRE.view]), ...f(TAG.sort, [SORT_WIRE.asc])]))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses enum value 0', () => {
        expect(failure(frameText([...f(TAG.context, 'c'), ...f(TAG.target, [0])]))).toMatchObject({ reason: 'corrupt' });
    });

    it('refuses empty strings, empty lists and invalid UTF-8', () => {
        expect(failure(frameText([...f(TAG.context, []), ...TARGET_CONTEXT]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...f(TAG.context, [0xc3, 0x28]), ...TARGET_CONTEXT]))).toMatchObject({ reason: 'corrupt' });
        const view = [...f(TAG.view, 'pods'), ...f(TAG.target, [TARGET_WIRE.view])];
        expect(failure(frameText([...view, ...f(TAG.namespaces, [])]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...view, ...f(TAG.namespaces, [0])]))).toMatchObject({ reason: 'corrupt' });
        expect(failure(frameText([...view, ...f(TAG.namespaces, [3, 0x61])]))).toMatchObject({ reason: 'corrupt' });
        expect(parsed(frameText([...view, ...f(TAG.namespaces, [1, 0x61, 1, 0x2a])])).namespaces).toEqual(['a', '*']);
    });
});

// ---------------------------------------------------------------------------------------------
// Sanitizer
// ---------------------------------------------------------------------------------------------

describe('sanitizeLink: identity fields', () => {
    it('lower-cases UIDs and keys and drops malformed ones', () => {
        expect(sanitizeLink({
            target: 'context',
            cluster: { context: 'c', serverKey: SERVER_KEY.toUpperCase(), clusterKey: CLUSTER_KEY.toUpperCase(), uid: CLUSTER_UID.toUpperCase() },
        })).toEqual({ target: 'context', cluster: { context: 'c', serverKey: '5c1e9a07d2b84f63a90e1d7c', clusterKey: 'e04b7f2a91c65d38b2f0a7e4', uid: '3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f' } });
        expect(sanitizeLink({
            target: 'context',
            cluster: { context: 'c', serverKey: `${SERVER_KEY}0`, clusterKey: 'g04b7f2a91c65d38b2f0a7e4', uid: TOKEN },
        })).toEqual({ target: 'context', cluster: { context: 'c' } });
    });

    it('keeps namespaces with "*" and the order of the selection', () => {
        expect(sanitizeLink({ target: 'view', cluster: { context: 'c' }, view: 'pods', namespaces: ['*', 'shop'] }).namespaces).toEqual(['*', 'shop']);
    });

    it('keeps 64 namespaces and drops 65', () => {
        const ns = Array.from({ length: MAX_NAMESPACES + 1 }, (_, i) => `ns-${i}`);
        expect(sanitizeLink({ target: 'view', cluster: { context: 'c' }, view: 'pods', namespaces: ns.slice(0, 64) }).namespaces).toHaveLength(64);
        const input: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'pods', namespaces: ns };
        const clean = sanitizeLink(input);
        expect(clean).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'pods' });
        expect(linkDrops(input, clean)).toEqual(['the namespace selection (more than 64 namespaces)']);
    });

    it('drops the whole selection for one invalid namespace name', () => {
        const input: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'pods', namespaces: ['shop', 'Shop'] };
        expect(sanitizeLink(input).namespaces).toBeUndefined();
        expect(linkDrops(input, sanitizeLink(input))).toEqual(['the namespace selection (a namespace name is not valid)']);
    });

    it('keeps namespaces only for namespaced list views', () => {
        const nodes: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'nodes', namespaces: ['shop'] };
        expect(sanitizeLink(nodes)).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'nodes' });
        expect(linkDrops(nodes, sanitizeLink(nodes))).toEqual(['the namespace selection (Nodes has no namespaces)']);
        expect(sanitizeLink({ ...nodes, view: 'metrics-overview' }).namespaces).toBeUndefined();
        expect(sanitizeLink({ ...nodes, view: 'cr:cert-manager.io:v1:clusterissuers:ClusterIssuer:false' }).namespaces).toBeUndefined();
        expect(sanitizeLink({ ...nodes, view: 'cr:cert-manager.io:v1:certificates:Certificate:true' }).namespaces).toEqual(['shop']);
        expect(sanitizeLink({ ...POD_LOGS, namespaces: ['shop'] }).namespaces).toBeUndefined();
    });

    it('keeps a sort with a known direction', () => {
        const base: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'pods' };
        expect(sanitizeLink({ ...base, sort: { key: 'restarts', direction: 'desc' } }).sort).toEqual({ key: 'restarts', direction: 'desc' });
        expect(sanitizeLink({ ...base, sort: { key: 'restarts', direction: 'asc' } }).sort).toEqual({ key: 'restarts', direction: 'asc' });
        expect(sanitizeLink({ ...base, sort: { key: 'restarts', direction: 'sideways' } } as any).sort).toBeUndefined();
        expect(sanitizeLink({ ...base, sort: { key: 'a b', direction: 'asc' } }).sort).toBeUndefined();
    });

    it('strips invisible characters from the context name and counts code points', () => {
        const input: LinkSpec = { target: 'context', cluster: { context: '‮prod​-eu­﻿\u0007' } };
        expect(sanitizeLink(input).cluster.context).toBe('prod-eu');
        expect(linkDrops(input, sanitizeLink(input))).toEqual(['invisible or control characters in the context name']);
        expect(sanitizeLink({ target: 'context', cluster: { context: '\u{1F600}'.repeat(253) } }).cluster.context).toBe('\u{1F600}'.repeat(253));
        expect(sanitizeLink({ target: 'context', cluster: { context: 'x'.repeat(254) } }).cluster.context).toBe('');
        expect(sanitizeLink({ target: 'context', cluster: { context: '​‮' } }).cluster.context).toBe('');
    });
});

describe('sanitizeLink: object names', () => {
    const row = (name: string): LinkSpec => ({ target: 'view', cluster: { context: 'c' }, view: 'clusterroles', resource: { name } });

    it('accepts every name the API allows in a path segment', () => {
        for (const name of ['system:controller:attachdetach-controller', 'Admin_Role.v2', 'a', 'x'.repeat(253), '\u{1F600}'.repeat(253), 'café', 'a..b', '...']) {
            expect(sanitizeLink(row(name)).resource, name).toEqual({ kind: 'ClusterRole', name });
        }
    });

    it('rejects names that are not path segments or that hide characters', () => {
        for (const name of ['', '.', '..', 'a/b', 'a%2Fb', 'a b', 'a\tb', 'a​b', 'a‮b', 'a b', 'a b', 'x'.repeat(254)]) {
            const input = row(name);
            expect(sanitizeLink(input).resource, JSON.stringify(name)).toBeUndefined();
        }
        expect(linkDrops(row('a/b'), sanitizeLink(row('a/b')))).toEqual(['the object name']);
    });

    it('requires a namespace for a namespaced kind and drops it for a cluster-scoped kind', () => {
        const noNs: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'pods', resource: { name: 'p' } };
        expect(sanitizeLink(noNs).resource).toBeUndefined();
        expect(linkDrops(noNs, sanitizeLink(noNs))).toEqual(['the object (its namespace is missing or not valid)']);
        const nodeNs: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'nodes', resource: { name: 'worker-3', namespace: 'shop' } };
        expect(sanitizeLink(nodeNs).resource).toEqual({ kind: 'Node', name: 'worker-3' });
        expect(linkDrops(nodeNs, sanitizeLink(nodeNs))).toEqual(['the object namespace (the kind is not namespaced)']);
    });
});

describe('sanitizeLink: views, kinds and actions', () => {
    const tab = (view: string | undefined, kind: string | undefined, action: any, extra: Partial<LinkSpec> = {}): LinkSpec => ({
        target: 'tab', cluster: { context: 'c' }, view, resource: { kind, namespace: 'shop', name: 'x' }, action, ...extra,
    });

    it('allows only linkable views', () => {
        for (const view of ['embedded-browser', 'flow-timeline', 'multi-log-viewer', 'resource-diff', 'rbac-checker', 'metrics', 'unknown', '__proto__', 'constructor', 'cr:..:api:v1:Kind:false']) {
            expect(sanitizeLink({ target: 'view', cluster: { context: 'c' }, view }), view).toEqual({ target: 'context', cluster: { context: 'c' } });
        }
        const browser: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'embedded-browser' };
        expect(linkDrops(browser, sanitizeLink(browser))).toEqual(['the view (Embedded Browser cannot be linked)']);
        for (const view of ['pods', 'metrics-overview', 'helmreleases', 'crds', 'cr:cert-manager.io:v1:certificates:Certificate:true']) {
            expect(sanitizeLink({ target: 'view', cluster: { context: 'c' }, view }).view).toBe(view);
        }
    });

    it('requires the kind of an object to be the kind of its view', () => {
        const input: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'pods', resource: { kind: 'Secret', namespace: 'shop', name: 'db' } };
        expect(sanitizeLink(input)).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'pods' });
        expect(linkDrops(input, sanitizeLink(input))).toEqual(['the object (a Secret is not shown in Pods)']);
        expect(sanitizeLink(tab('secrets', 'Pod', 'details'))).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'secrets' });
        expect(sanitizeLink(tab('cr:example.com:v1:widgets:Widget:true', 'Gadget', 'details')).resource).toBeUndefined();
    });

    it('gives a view without a kind no object', () => {
        const input: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'metrics-overview', resource: { name: 'x' } };
        expect(sanitizeLink(input)).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'metrics-overview' });
        expect(linkDrops(input, sanitizeLink(input))).toEqual(['the object (the view lists no objects)']);
    });

    it('fills the kind from the view and the view of a tab from a built-in kind', () => {
        expect(sanitizeLink({ target: 'view', cluster: { context: 'c' }, view: 'pods', resource: { namespace: 'shop', name: 'p' } }).resource).toEqual({ kind: 'Pod', namespace: 'shop', name: 'p' });
        expect(sanitizeLink(tab(undefined, 'Deployment', 'edit'))).toEqual({
            target: 'tab', cluster: { context: 'c' }, view: 'deployments', resource: { kind: 'Deployment', namespace: 'shop', name: 'x' }, action: 'edit',
        });
    });

    it('allows logs, shell and files only for the kinds that have them', () => {
        const ok: Array<[string, string, string]> = [
            ['pods', 'Pod', 'logs'], ['pods', 'Pod', 'shell'], ['pods', 'Pod', 'files'], ['deployments', 'Deployment', 'logs'],
            ['statefulsets', 'StatefulSet', 'logs'], ['daemonsets', 'DaemonSet', 'logs'], ['replicasets', 'ReplicaSet', 'logs'],
            ['jobs', 'Job', 'logs'], ['cronjobs', 'CronJob', 'logs'], ['secrets', 'Secret', 'deps'], ['configmaps', 'ConfigMap', 'edit'],
        ];
        for (const [view, kind, action] of ok) expect(sanitizeLink(tab(view, kind, action)).action, `${kind} ${action}`).toBe(action);
        const node: LinkSpec = { target: 'tab', cluster: { context: 'c' }, view: 'nodes', resource: { name: 'n' }, action: 'shell' };
        expect(sanitizeLink(node).action).toBe('shell');
        expect(sanitizeLink({ ...node, action: 'files' }).target).toBe('view');
        expect(sanitizeLink({ ...node, action: 'logs' }).target).toBe('view');
        const bad: Array<[string, string, string]> = [
            ['configmaps', 'ConfigMap', 'logs'], ['deployments', 'Deployment', 'shell'], ['deployments', 'Deployment', 'files'], ['pods', 'Pod', 'yaml'],
            // Kinds without a details panel, and Secret editors (they show the values).
            ['configmaps', 'ConfigMap', 'details'], ['secrets', 'Secret', 'details'], ['secrets', 'Secret', 'edit'],
        ];
        for (const [view, kind, action] of bad) {
            expect(sanitizeLink(tab(view, kind, action)), `${kind} ${action}`).toEqual({
                target: 'view', cluster: { context: 'c' }, view, resource: { kind, namespace: 'shop', name: 'x' },
            });
        }
        const cm = tab('configmaps', 'ConfigMap', 'logs');
        expect(linkDrops(cm, sanitizeLink(cm))).toEqual(['the Logs tab (ConfigMap objects have no Logs tab in a link)']);
        const secret = tab('secrets', 'Secret', 'edit');
        expect(linkDrops(secret, sanitizeLink(secret))).toEqual(['the Edit tab (a Secret link never opens its values)']);
    });

    it('gives custom resources the custom resource actions only, also for a Kind named like a built-in kind', () => {
        const volcano = 'cr:batch.volcano.sh:v1alpha1:jobs:Job:true';
        expect(sanitizeLink(tab(volcano, 'Job', 'logs')).target).toBe('view');
        expect(sanitizeLink(tab(volcano, 'Job', 'deps')).target).toBe('view');
        expect(sanitizeLink(tab(volcano, 'Job', 'edit')).action).toBe('edit');
    });

    it('keeps a container only for pod logs, shell and files', () => {
        expect(sanitizeLink(tab('pods', 'Pod', 'logs', { container: 'api' })).container).toBe('api');
        expect(sanitizeLink(tab('pods', 'Pod', 'files', { container: 'api' })).container).toBe('api');
        expect(sanitizeLink(tab('pods', 'Pod', 'details', { container: 'api' })).container).toBeUndefined();
        expect(sanitizeLink(tab('deployments', 'Deployment', 'logs', { container: 'api' })).container).toBeUndefined();
        const upper = tab('pods', 'Pod', 'shell', { container: 'API' });
        expect(sanitizeLink(upper).container).toBeUndefined();
        expect(linkDrops(upper, sanitizeLink(upper))).toEqual(['the container name']);
    });

    it('keeps only the details sub-tabs that the details panel of the kind has', () => {
        expect(sanitizeLink(tab('pods', 'Pod', 'details', { detailTab: 'events' })).detailTab).toBe('events');
        expect(sanitizeLink(tab('pods', 'Pod', 'details', { detailTab: 'volumes' })).detailTab).toBe('volumes');
        expect(sanitizeLink(tab('deployments', 'Deployment', 'details', { detailTab: 'metrics' })).detailTab).toBe('metrics');
        expect(sanitizeLink(tab('deployments', 'Deployment', 'details', { detailTab: 'volumes' })).detailTab).toBeUndefined();
        expect(sanitizeLink(tab('pods', 'Pod', 'logs', { detailTab: 'events' })).detailTab).toBeUndefined();
        expect(sanitizeLink(tab('cr:example.com:v1:widgets:Widget:true', 'Widget', 'details', { detailTab: 'events' })).detailTab).toBe('events');
        expect(sanitizeLink(tab('cr:example.com:v1:widgets:Widget:true', 'Widget', 'details', { detailTab: 'volumes' })).detailTab).toBeUndefined();
        const odd = tab('pods', 'Pod', 'details', { detailTab: 'x'.repeat(100) });
        expect(linkDrops(odd, sanitizeLink(odd))).toEqual(['the details sub-tab']);
    });

    it('turns a tab without object or action into a view link, and a link without a view into a context link', () => {
        const noRes: LinkSpec = { target: 'tab', cluster: { context: 'c' }, view: 'pods', action: 'logs' };
        expect(sanitizeLink(noRes)).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'pods' });
        expect(linkDrops(noRes, sanitizeLink(noRes))).toEqual(['the tab (a tab link needs an object)']);
        const noAction: LinkSpec = { target: 'tab', cluster: { context: 'c' }, view: 'pods', resource: { namespace: 's', name: 'p' } };
        expect(sanitizeLink(noAction)).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'pods', resource: { kind: 'Pod', namespace: 's', name: 'p' } });
        expect(linkDrops(noAction, sanitizeLink(noAction))).toEqual(['the tab (the link names no tab action)']);
        expect(sanitizeLink({ target: 'tab', cluster: { context: 'c' }, action: 'logs' })).toEqual({ target: 'context', cluster: { context: 'c' } });
        expect(sanitizeLink({ target: 'view', cluster: { context: 'c' } })).toEqual({ target: 'context', cluster: { context: 'c' } });
        expect(sanitizeLink({ target: 'bogus', cluster: { context: 'c' }, view: 'pods' } as any)).toEqual({ target: 'context', cluster: { context: 'c' } });
    });

    it('is idempotent', () => {
        const inputs: LinkSpec[] = [POD_LOGS, ...GOLDEN.map(g => g.link), tab('configmaps', 'ConfigMap', 'logs'), { target: 'tab', cluster: { context: 'c' }, view: 'pods', action: 'logs' }];
        for (const input of inputs) {
            const once = sanitizeLink(input);
            expect(sanitizeLink(once)).toEqual(once);
            expect(linkDrops(once, sanitizeLink(once))).toEqual([]);
        }
    });
});

// ---------------------------------------------------------------------------------------------
// Secrets and display safety
// ---------------------------------------------------------------------------------------------

describe('secrets never enter a link', () => {
    it('drops fields that are not part of the format', () => {
        const hostile: any = {
            ...POD_LOGS,
            data: { password: TOKEN },
            resource: { ...POD_LOGS.resource, data: { token: TOKEN }, stringData: { a: TOKEN } },
            cluster: { ...CLUSTER, token: TOKEN, clientKey: TOKEN },
            yaml: `apiVersion: v1\ndata:\n  token: ${TOKEN}`,
        };
        const text = encodeLink(hostile);
        expect(text).not.toContain(TOKEN);
        expect(bodyText(text)).not.toContain('eyJhbGci');
        expect(JSON.stringify(parsed(text))).not.toContain('eyJhbGci');
    });

    it('never writes search text, the server URL or the cluster entry name', () => {
        const hostile: any = {
            target: 'view',
            cluster: { context: 'c', server: `https://admin:${TOKEN}@k8s.example.com:6443/?token=${TOKEN}`, cluster: `arn:${TOKEN}` },
            view: 'pods',
            search: `token=${TOKEN}`,
        };
        const text = encodeLink(hostile);
        expect(bodyText(text)).not.toContain('eyJhbGci');
        expect(bodyText(text)).not.toContain('k8s.example.com');
        expect(bodyText(text)).not.toContain('arn:');
        expect(parsed(text)).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'pods' });
    });

    it('rejects values that are not identities in identity fields', () => {
        const clean = sanitizeLink({
            target: 'tab',
            cluster: { context: 'c' },
            view: 'secrets',
            resource: { kind: 'Secret', namespace: 'default', name: `token ${TOKEN}`, uid: TOKEN },
            action: 'details',
            container: 'has spaces and = signs',
            detailTab: 'x'.repeat(100),
        });
        expect(clean).toEqual({ target: 'view', cluster: { context: 'c' }, view: 'secrets' });
    });

    it('keeps a Secret identity but nothing of its content', () => {
        const secretTab: any = {
            target: 'tab', cluster: CLUSTER, view: 'secrets',
            resource: { kind: 'Secret', namespace: 'prod', name: 'db-credentials', data: { password: 'hunter2' } },
            action: 'details',
        };
        const text = encodeLink(secretTab);
        expect(bodyText(text)).not.toContain('hunter2');
        expect(parsed(text).resource).toEqual({ kind: 'Secret', namespace: 'prod', name: 'db-credentials' });
    });

    it('refuses a token-shaped name for a kind whose names are DNS-1123 subdomains', () => {
        for (const view of ['configmaps', 'secrets', 'pods', 'cr:example.com:v1:widgets:Widget:true']) {
            const link: LinkSpec = { target: 'tab', cluster: { context: 'c' }, view, resource: { namespace: 'shop', name: TOKEN }, action: 'edit' };
            expect(sanitizeLink(link).resource).toBeUndefined();
            expect(buildLink(link).drops, view).toContain('the object name');
        }
        // A custom resource whose Kind is spelled like an RBAC kind gets the custom resource rule.
        const crRole: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'cr:example.com:v1:roles:Role:true', resource: { kind: 'Role', namespace: 'shop', name: 'system:x' } };
        expect(sanitizeLink(crRole).resource).toBeUndefined();
    });

    it('keeps the path segment names of RBAC objects', () => {
        for (const name of ['system:controller:job-controller', 'edit@team', 'a+b=c']) {
            const link: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'clusterroles', resource: { kind: 'ClusterRole', name } };
            expect(sanitizeLink(link).resource?.name).toBe(name);
        }
        for (const name of ['a/b', 'a%2Fb', 'a b', '.', '..']) {
            const link: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'clusterroles', resource: { kind: 'ClusterRole', name } };
            expect(sanitizeLink(link).resource).toBeUndefined();
        }
    });

    it('shows a token-shaped context or RBAC object name to the sender verbatim', () => {
        const link: LinkSpec = { target: 'tab', cluster: { context: TOKEN }, view: 'roles', resource: { namespace: 'shop', name: TOKEN }, action: 'edit' };
        expect(sanitizeLink(link).resource?.name).toBe(TOKEN);
        expect(describeLink(link)).toBe(`Role shop/${TOKEN}: Edit on ${TOKEN}`);
        expect(describeLink({ target: 'context', cluster: { context: TOKEN } })).toBe(`Context ${TOKEN}`);
    });

    it('shows no bidi or zero-width characters', () => {
        const link: LinkSpec = { target: 'view', cluster: { context: 'prod‮⁦-eu​' }, view: 'pods' };
        const text = describeLink(link);
        expect(text).toBe('Pods on prod-eu');
        expect(text).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        expect(parsed(encodeLink(link)).cluster.context).toBe('prod-eu');
    });
});

// ---------------------------------------------------------------------------------------------
// Description and label
// ---------------------------------------------------------------------------------------------

describe('describeLink and linkLabel', () => {
    it('describe the golden links', () => {
        expect(GOLDEN.map(g => describeLink(g.link))).toEqual([
            'Context prod-eu',
            'Deployments at shop/checkout-api in shop, payments, sorted by age (descending) on prod-eu',
            'Pod shop/checkout-api-7d9f8b6c5-x2kqp: Logs (container checkout-api) on prod-eu',
            'Pod shop/checkout-api-7d9f8b6c5-x2kqp: Details (Events tab) on prod-eu',
            'Certificate list in all namespaces on prod-eu',
            'Node worker-3: Shell on prod-eu',
        ]);
        expect(GOLDEN.map(g => linkLabel(g.link))).toEqual(['Context', 'Deployments', 'PodLogs', 'PodDetails', 'CertificateList', 'NodeShell']);
    });

    it('use the menu labels and say "list" only for lists without a plural label', () => {
        const view = (v: string): LinkSpec => ({ target: 'view', cluster: { context: 'c' }, view: v });
        expect(describeLink(view('pvcs'))).toBe('PVCs on c');
        expect(linkLabel(view('pvcs'))).toBe('PVCs');
        expect(describeLink(view('metrics-overview'))).toBe('Metrics Overview on c');
        expect(linkLabel(view('metrics-overview'))).toBe('MetricsOverview');
        expect(describeLink(view('crds'))).toBe('Custom Resource Definitions on c');
        expect(describeLink(view('helmreleases'))).toBe('Helm Releases on c');
        expect(describeLink({ ...view('pods'), namespaces: ['shop'] })).toBe('Pods in shop on c');
    });

    it('use the action words from ACTION_TEXT', () => {
        expect(ACTION_TEXT).toEqual({ details: 'Details', edit: 'Edit', deps: 'Dependencies', logs: 'Logs', shell: 'Shell', files: 'Files' });
        const deps: LinkSpec = { target: 'tab', cluster: { context: 'c' }, view: 'deployments', resource: { namespace: 's', name: 'api' }, action: 'deps' };
        expect(describeLink(deps)).toBe('Deployment s/api: Dependencies on c');
        expect(linkLabel(deps)).toBe('DeploymentDependencies');
        expect(linkLabel({ ...deps, action: 'edit' })).toBe('DeploymentEdit');
    });

    it('keep the action and trim the kind in a long label', () => {
        const long: LinkSpec = { target: 'tab', cluster: { context: 'c' }, view: 'validatingwebhooks', resource: { name: 'w' }, action: 'deps' };
        expect(linkLabel(long)).toBe('ValidatingWebhookConfiguratiDependencies');
        expect(linkLabel(long)).toHaveLength(40);
    });

    it('describe what the link really carries', () => {
        const input: LinkSpec = { target: 'tab', cluster: { context: 'c' }, view: 'configmaps', resource: { namespace: 's', name: 'cfg' }, action: 'logs' };
        expect(describeLink(input)).toBe('ConfigMaps at s/cfg on c');
        expect(linkLabel(input)).toBe('ConfigMaps');
        expect(encodeLink(input)).toMatch(/^KUBIKLES_LINK_ConfigMaps_/);
    });

    it('agree with each other', () => {
        for (const g of GOLDEN) {
            const l = linkLabel(g.link);
            const words = describeLink(g.link).split(/[^A-Za-z0-9]+/).map(w => w.toLowerCase());
            const parts = l.match(/[A-Z][a-z0-9]*|[a-z0-9]+/g) ?? [];
            for (const p of parts) expect(words.join(''), `${l} in ${describeLink(g.link)}`).toContain(p.toLowerCase());
        }
    });

    it('never put the marker word into the label', () => {
        const link: LinkSpec = { target: 'view', cluster: { context: 'c' }, view: 'cr:example.com:v1:things:KUBIKLESThing:true' };
        expect(linkLabel(link)).toBe('KubiklesThingList');
        expect(parsed(encodeLink(link)).view).toBe(link.view);
    });
});

// ---------------------------------------------------------------------------------------------
// Clipboard
// ---------------------------------------------------------------------------------------------

describe('parseLink: clipboard text', () => {
    const text = encodeLink(POD_LOGS);
    const want = sanitizeLink(POD_LOGS);

    it('finds the link inside a chat message', () => {
        expect(parsed(`look at this: ${text} thanks`)).toEqual(want);
    });

    it('tolerates line breaks and spaces that a chat app put inside', () => {
        expect(parsed(`${text.slice(0, 40)}\n${text.slice(40, 90)} ${text.slice(90)}`)).toEqual(want);
        expect(parsed(`${text.slice(0, 5)}\r\n${text.slice(5)}`)).toEqual(want);
    });

    it('tolerates Markdown escapes, quote prefixes and hyphenation', () => {
        expect(parsed(text.replace(/_/g, '\\_'))).toEqual(want);
        const quoted = (text.match(/.{1,30}/g) ?? []).map(line => `> ${line}`).join('\n');
        expect(parsed(`> Have a look:\n${quoted}\n> thanks`)).toEqual(want);
        const nested = (text.match(/.{1,30}/g) ?? []).map(line => `>> ${line}`).join('\n');
        expect(parsed(nested)).toEqual(want);
        const hyphenated = (text.match(/.{1,25}/g) ?? []).join('-\n');
        expect(parsed(hyphenated)).toEqual(want);
    });

    it('tolerates invisible characters', () => {
        expect(parsed(text.split('').join('​'))).toEqual(want);
        expect(parsed(`‮${text.slice(0, 30)}­${text.slice(30)}﻿`)).toEqual(want);
    });

    it('cleans only a bounded window after the marker', () => {
        const far = `${text.slice(0, 60)}${' '.repeat(20000)}${text.slice(60)}`;
        expect(failure(far)).toMatchObject({ reason: 'incomplete' });
    });

    it('tries every candidate until one parses', () => {
        const broken = text.slice(0, 50);
        const damaged = `${text.slice(0, 60)}#${text.slice(61)}`;
        expect(parsed(`${broken}\n\nKUBIKLES is a client.\n${damaged}\n${text}`)).toEqual(want);
    });

    it('says a link is cut off only when its _END marker is missing', () => {
        expect(failure(text.slice(0, text.length - 12))).toMatchObject({ reason: 'incomplete' });
        expect(failure(text.slice(0, text.length - 4))).toMatchObject({ reason: 'incomplete' });
        expect(failure('KUBIKLES_LINK_')).toMatchObject({ reason: 'incomplete' });
    });

    it('says a link is damaged when _END is there but the payload is broken', () => {
        const i = text.indexOf('_', 'KUBIKLES_LINK_PodLogs'.length) + 10;
        expect(failure(`${text.slice(0, i)}#${text.slice(i + 1)}`)).toMatchObject({ reason: 'corrupt', message: expect.stringMatching(/damaged/) });
        const swapped = `${text.slice(0, i)}${text[i] === 'a' ? 'b' : 'a'}${text.slice(i + 1)}`;
        expect(failure(swapped)).toMatchObject({ reason: 'corrupt' });
    });

    it('reports nothing for unrelated text', () => {
        expect(failure('hello')).toMatchObject({ reason: 'none' });
        expect(failure('')).toMatchObject({ reason: 'none' });
        expect(failure('KUBIKLES is a Kubernetes client')).toMatchObject({ reason: 'none' });
        expect(parseLink(null)).toMatchObject({ ok: false, reason: 'none' });
        expect(parseLink(undefined)).toMatchObject({ ok: false, reason: 'none' });
    });

    it('reads only the first 64 KiB', () => {
        const filler = 'x'.repeat(MAX_CLIPBOARD_CHARS - text.length - 1);
        expect(parsed(`${filler} ${text}`)).toEqual(want);
        expect(failure(`${filler}xx ${text}`)).toMatchObject({ reason: 'incomplete' });
        expect(failure(`${'x'.repeat(MAX_CLIPBOARD_CHARS)}${text}`)).toMatchObject({ reason: 'none' });
    });
});

describe('parseLink: hostile clipboards', () => {
    /** A frame with version 1, the DEFLATE flag and a valid CRC whose body inflates beyond MAX_BODY_BYTES. */
    function bombLink(): string {
        const bits: number[] = [];
        const code = (c: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((c >>> i) & 1); };
        bits.push(1, 1, 0); // BFINAL, BTYPE 01
        code(0x30 + 0x61, 8); // literal 'a'
        for (let i = 0; i < 40; i++) {
            code(0xc0 + 5, 8); // length 258
            code(0, 5); // distance 1
        }
        code(0, 7); // end of block
        const packed = new Uint8Array(Math.ceil(bits.length / 8));
        bits.forEach((b, i) => { packed[i >> 3] |= b << (i & 7); });
        return frameText(packed, { flags: FLAG_DEFLATE });
    }

    function randomFrameLink(len: number): string {
        return frameText(Array.from({ length: len }, () => Math.floor(rnd() * 256)));
    }

    const fill = (unit: string) => unit.repeat(Math.ceil(MAX_CLIPBOARD_CHARS / unit.length) + 1);
    const CLIPBOARDS: Record<string, string> = {
        'many small candidates': fill('KUBIKLES_LINK_A_bbbbbbbb_END '),
        'many longest payloads with a valid CRC': fill(`${randomFrameLink(4400)} `),
        'many inflate bombs with a valid CRC': fill(`${bombLink()} `),
        'markers broken by invisible characters': fill('K​U​B​I​K​L​E​S​ \\_'),
        'markers followed by long whitespace': fill(`KUBIKLES_LINK_A_${' '.repeat(12000)}`),
        'one marker and 64 KiB of digits': `KUBIKLES_LINK_A_${'1'.repeat(MAX_CLIPBOARD_CHARS)}_END`,
        'quote prefixes and hyphens': fill('> KUBIKLES_LINK_-\n> A_-\n'),
    };

    it('parses each in under 50 ms', () => {
        expect(bombLink().length).toBeLessThan(150);
        for (const [name, clip] of Object.entries(CLIPBOARDS)) {
            parseLink(clip); // warm up
            const start = performance.now();
            const result = parseLink(clip);
            const ms = performance.now() - start;
            expect(result.ok, name).toBe(false);
            expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(50);
        }
    });
});

// ---------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------

describe('limits', () => {
    const MAX_CR_VIEW = `cr:${[label(63), label(63), label(63), label(61)].join('.')}:${label(63)}:${label(63)}:K${label(62).replace(/[0-9]/g, 'q')}:true`;
    const MAX_CLUSTER = { context: cjk(253), serverKey: SERVER_KEY, clusterKey: CLUSTER_KEY, uid: CLUSTER_UID };
    // The largest link: only RBAC objects take names outside DNS-1123, so a RoleBinding row with
    // a name of 253 four-byte code points beats the longest custom resource view.
    const MAX_LINK: LinkSpec = {
        target: 'view',
        cluster: MAX_CLUSTER,
        view: 'rolebindings',
        sort: { key: label(64), direction: 'desc' },
        resource: { kind: 'RoleBinding', namespace: label(63), name: cjk(253), uid: POD_UID },
    };
    const MAX_CR_LINK: LinkSpec = {
        target: 'view',
        cluster: MAX_CLUSTER,
        view: MAX_CR_VIEW,
        sort: { key: label(64), direction: 'desc' },
        resource: { kind: MAX_CR_VIEW.split(':')[4], namespace: label(63), name: [label(63), label(63), label(63), label(61)].join('.'), uid: POD_UID },
    };

    it('round-trips a maximal link without namespaces', () => {
        const built = buildLink(MAX_LINK);
        expect(built.drops).toEqual([]);
        expect(built.link).toEqual(MAX_LINK);
        expect(bodyText(built.text).length).toBe(2243);
        // The frame starts with the version byte, so 2249 frame bytes never need more than 3021 digits.
        expect(payloadOf(built.text).length).toBeLessThanOrEqual(3021);
        expect(parsed(built.text)).toEqual(MAX_LINK);
    });

    it('round-trips the longest custom resource view with the longest DNS name, and it is shorter', () => {
        expect(MAX_CR_VIEW.length).toBe(453);
        const built = buildLink(MAX_CR_LINK);
        expect(built.drops).toEqual([]);
        expect(parsed(built.text)).toEqual(MAX_CR_LINK);
        expect(bodyText(built.text).length).toBeLessThan(2243);
    });

    it('keeps 64 namespaces of 63 characters next to typical fields', () => {
        const link: LinkSpec = { target: 'view', cluster: CLUSTER, view: 'pods', namespaces: Array.from({ length: 64 }, () => label(63)), sort: { key: 'age', direction: 'asc' } };
        const built = buildLink(link);
        expect(built.drops).toEqual([]);
        expect(parsed(built.text)).toEqual(link);
    });

    it('drops the namespace selection when the link would be too long, and says so', () => {
        const input: LinkSpec = { ...MAX_LINK, namespaces: Array.from({ length: 64 }, () => label(63)) };
        const built = buildLink(input);
        expect(built.link).toEqual(MAX_LINK);
        expect(built.drops).toEqual(['the namespace selection (the link would be too long)']);
        expect(payloadOf(built.text).length).toBeLessThanOrEqual(MAX_PAYLOAD_CHARS);
        expect(sanitizeLink(input)).toEqual(MAX_LINK);
    });

    it('never throws for any input and always reads back its own output', () => {
        const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
        const views = ['pods', 'nodes', 'secrets', 'metrics-overview', 'embedded-browser', MAX_CR_VIEW, 'cr:a.b:v1:xs:X:false', undefined, '__proto__'];
        const names = ['p', TOKEN, cjk(253), 'a/b', '', '.', label(63)];
        for (let i = 0; i < 300; i++) {
            const input: any = {
                target: pick(['context', 'view', 'tab', 'bogus', undefined]),
                cluster: pick([CLUSTER, { context: cjk(300) }, { context: 'c', uid: 'x' }, undefined, null]),
                view: pick(views),
                namespaces: pick([undefined, [], ['*'], ['a', 'b'], Array.from({ length: 64 }, () => label(63)), ['A']]),
                sort: pick([undefined, { key: 'age', direction: 'desc' }, { key: label(64), direction: 'asc' }, { key: 'x' }]),
                resource: pick([undefined, null, { name: pick(names), namespace: pick(['shop', label(63), 'Bad']), kind: pick([undefined, 'Pod', 'Node', 'X']), uid: pick([undefined, POD_UID, 'x']) }]),
                action: pick([undefined, 'details', 'edit', 'deps', 'logs', 'shell', 'files', 'bogus']),
                container: pick([undefined, 'api', 'API']),
                detailTab: pick([undefined, 'events', 'basic', 'x']),
                search: TOKEN,
            };
            const built = buildLink(input);
            expect(parsed(built.text)).toEqual(built.link);
            expect(payloadOf(built.text).length).toBeLessThanOrEqual(MAX_PAYLOAD_CHARS);
            expect(built.text).not.toContain(TOKEN.slice(0, 20));
        }
    });

    it('stays short for a typical pod logs link', () => {
        expect(encodeLink(POD_LOGS).length).toBeLessThan(SHORT_POD_LOGS_LINK_CHARS);
    });

    it('compresses links that repeat text and stores the others', () => {
        // Measured: a pod logs link stores 129 instead of 135 body bytes, a list link with 20
        // namespaces 156 instead of 397. A context link does not shrink and stays stored.
        const ns: LinkSpec = { target: 'view', cluster: CLUSTER, view: 'pods', namespaces: Array.from({ length: 20 }, (_, i) => `team-${i}-services`) };
        const nsBytes = decodeBase62(payloadOf(encodeLink(ns)));
        expect(nsBytes[1]).toBe(FLAG_DEFLATE);
        const raw = inflateRaw(nsBytes.subarray(2, nsBytes.length - 4)).length;
        expect(nsBytes.length - 6).toBeLessThan(raw / 2);
        const podBytes = decodeBase62(payloadOf(encodeLink(POD_LOGS)));
        expect(podBytes[1]).toBe(FLAG_DEFLATE);
        expect(podBytes.length - 6).toBeLessThan(inflateRaw(podBytes.subarray(2, podBytes.length - 4)).length);
        expect(decodeBase62(payloadOf(encodeLink({ target: 'context', cluster: CLUSTER })))[1]).toBe(0);
    });

    it('uses frozen wire values', () => {
        expect(TARGET_WIRE).toEqual({ context: 1, view: 2, tab: 3 });
        expect(ACTION_WIRE).toEqual({ details: 1, edit: 2, deps: 3, logs: 4, shell: 5, files: 6 });
        expect(SORT_WIRE).toEqual({ asc: 1, desc: 2 });
        expect(TAG).toEqual({
            context: 0x01, clusterUid: 0x04, serverKey: 0x05, clusterKey: 0x06, view: 0x0b, target: 0x0f, namespaces: 0x10, sort: 0x11,
            resourceNamespace: 0x15, resourceName: 0x16, resourceUid: 0x17, container: 0x1f, detailTab: 0x20, action: 0x21,
        });
        expect([...RESERVED_TAGS.keys()]).toEqual([0x02, 0x03, 0x0a, 0x0c, 0x0d, 0x0e, 0x14, 0x1e]);
    });
});
