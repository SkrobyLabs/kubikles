/**
 * LinkSpec: a Kubikles link. It describes a place in the UI (a context, a view, a row of a list,
 * a bottom tab) so another Kubikles can go to the same place. It is encoded, not encrypted.
 * The format is frozen. docs/features/kubikles-link-format.md is its specification.
 *
 * Visible form:   KUBIKLES_LINK_<Label>_<payload>_END
 *   - Only letters, digits and underscores: one double-click selects it in any editor or chat.
 *   - KUBIKLES_LINK_ starts it and _END ends it, so a person sees when it was cut.
 *   - Label is a readable hint (PodLogs, Deployments, Context). The decoder ignores it.
 *   - payload is base62 of one frame: [version][flags][stored body][CRC-32].
 *
 * Frame invariant: the version byte is first and the CRC-32 (big-endian) is last. The decoder
 * reads the version before anything else, then the flags, then the CRC.
 *
 * The body is a list of tagged fields. Each field holds one identity or view parameter that
 * passed the checks in sanitizeLink. No field takes object content (Secret data, YAML, log
 * lines, terminal text), search text, the server URL or kubeconfig credentials. The context
 * name and object names are free text within their rules: they hold what their owners typed.
 */

import { decodeBase62, encodeBase62 } from './base62';
import { crc32 } from './crc32';
import { deflateRaw, inflateRaw } from './deflate';
import {
    DNS_LABEL_RE,
    LINK_ACTIONS,
    isDnsSubdomain,
    actionsForKind,
    detailTabsForKind,
    isNamespacedView,
    isLinkableView,
    kindForView,
    parseCrView,
    takesContainer,
    viewForKind,
    viewLabel,
    type LinkAction,
} from './kinds';

export type { LinkAction } from './kinds';

export const LINK_PREFIX = 'KUBIKLES_LINK';
export const LINK_SUFFIX = 'END';
export const LINK_VERSION = 1;

/** The label has 1 to 40 letters and digits. */
export const MAX_LABEL_CHARS = 40;
export const MIN_PAYLOAD_CHARS = 8;
/**
 * The longest payload a decoder reads. The largest body without namespaces (every field at its
 * limit) is 2243 bytes: a payload of 3021 characters. 6000 characters (a frame of at most 4466
 * bytes) leave room for 64 namespaces of 63 characters next to typical other fields. The encoder
 * drops the namespace selection when a link would be longer.
 */
export const MAX_PAYLOAD_CHARS = 6000;
/** parseLink reads only this much of the clipboard text. */
export const MAX_CLIPBOARD_CHARS = 64 * 1024;
/** The largest body a decoder inflates (the largest valid body is 6342 bytes). */
export const MAX_BODY_BYTES = 8 * 1024;
export const MAX_NAMESPACES = 64;
const MAX_CONTEXT_CHARS = 253;
const MAX_NAME_CHARS = 253;

export type LinkTarget = 'context' | 'view' | 'tab';
export type SortDirection = 'asc' | 'desc';

export interface LinkCluster {
    /** Context name on the sender's machine. */
    context: string;
    /** 24 lower-case hex characters: a digest of the API server URL (computed by the backend). */
    serverKey?: string;
    /** 24 lower-case hex characters: a digest of the kubeconfig cluster entry (computed by the backend). */
    clusterKey?: string;
    /** UID of the kube-system namespace: the identity of the cluster itself. */
    uid?: string;
}

export interface LinkResource {
    /** Always the kind of the view after sanitizeLink. */
    kind?: string;
    namespace?: string;
    name: string;
    uid?: string;
}

export interface LinkSort {
    key: string;
    direction: SortDirection;
}

export interface LinkSpec {
    target: LinkTarget;
    cluster: LinkCluster;
    /** Main view id (activeView): 'pods', 'metrics-overview', 'cr:group:version:plural:Kind:true'. */
    view?: string;
    /** Namespace selection of a namespaced list view ('*' is all namespaces). */
    namespaces?: string[];
    sort?: LinkSort;
    /** The row of the list (target 'view') or the object of the tab (target 'tab'). */
    resource?: LinkResource;
    action?: LinkAction;
    container?: string;
    detailTab?: string;
}

export type ParseFailure = 'none' | 'incomplete' | 'corrupt' | 'newer';

export type ParseResult =
    | { ok: true; link: LinkSpec }
    | { ok: false; reason: ParseFailure; message: string };

/** Words for the actions, for labels, toasts and menus. */
export const ACTION_TEXT: Readonly<Record<LinkAction, string>> = Object.freeze({
    details: 'Details',
    edit: 'Edit',
    deps: 'Dependencies',
    logs: 'Logs',
    shell: 'Shell',
    files: 'Files',
});

// ---------------------------------------------------------------------------------------------
// Wire values. These numbers never change: every link already shared depends on them.
// Value 0 is never used. A value that this build does not know comes from a newer Kubikles.
// ---------------------------------------------------------------------------------------------

export const TARGET_WIRE = Object.freeze({ context: 1, view: 2, tab: 3 } as const satisfies Record<LinkTarget, number>);
export const ACTION_WIRE = Object.freeze({ details: 1, edit: 2, deps: 3, logs: 4, shell: 5, files: 6 } as const satisfies Record<LinkAction, number>);
export const SORT_WIRE = Object.freeze({ asc: 1, desc: 2 } as const satisfies Record<SortDirection, number>);

/**
 * Field tags. These numbers never change. Tags 0x01-0x7F are optional: a reader skips a tag it
 * does not know. Tags 0x80-0xFF are critical: a reader that does not know one refuses the link
 * as newer. Tag 0 is never used. Tags appear in ascending order, each at most once.
 *
 * The numbers of the pre-release format stay where the field kept its meaning and layout. A
 * removed or changed field leaves its number in RESERVED_TAGS, and no field ever uses it again.
 */
export const TAG = Object.freeze({
    context: 0x01,
    clusterUid: 0x04,
    serverKey: 0x05,
    clusterKey: 0x06,
    view: 0x0b,
    target: 0x0f,
    namespaces: 0x10,
    sort: 0x11,
    resourceNamespace: 0x15,
    resourceName: 0x16,
    resourceUid: 0x17,
    container: 0x1f,
    detailTab: 0x20,
    action: 0x21,
} as const);

/** Tag numbers that no field may use again, with what they held in the pre-release format. */
export const RESERVED_TAGS: ReadonlyMap<number, string> = new Map([
    [0x02, 'kubeconfig cluster entry name (removed)'],
    [0x03, 'API server URL (removed)'],
    [0x0a, 'target with 0-based values (replaced by 0x0F)'],
    [0x0c, 'namespaces with a count prefix (replaced by 0x10)'],
    [0x0d, 'search text (removed)'],
    [0x0e, 'sort with a 0-based direction (replaced by 0x11)'],
    [0x14, 'resource kind (removed: the view gives the kind)'],
    [0x1e, 'action with 0-based values (replaced by 0x21)'],
]);
export const CRITICAL_TAG = 0x80;

/** Flag bit 0: the stored body is raw DEFLATE. Other bits come from a newer Kubikles. */
export const FLAG_DEFLATE = 0x01;
const KNOWN_FLAGS = FLAG_DEFLATE;

/** Lengths are unsigned LEB128 of at most 2 bytes. Writer and Reader share this limit. */
export const MAX_VARINT_BYTES = 2;
const MAX_VARINT = (1 << (7 * MAX_VARINT_BYTES)) - 1;

const UID_BYTES = 16;
const KEY_BYTES = 12;

function reverse<K extends string>(map: Readonly<Record<K, number>>): ReadonlyMap<number, K> {
    return new Map(Object.entries<number>(map).map(([k, v]) => [v, k as K]));
}
const TARGET_BY_WIRE = reverse<LinkTarget>(TARGET_WIRE);
const ACTION_BY_WIRE = reverse<LinkAction>(ACTION_WIRE);
const SORT_BY_WIRE = reverse<SortDirection>(SORT_WIRE);

// ---------------------------------------------------------------------------------------------
// Field checks. Every value is checked against a rule that admits identities only.
// ---------------------------------------------------------------------------------------------

/** Characters that are invisible or that change the display: C0, C1, format (bidi, zero width, soft hyphen, BOM), lone surrogates, line and paragraph separators. */
const INVISIBLE_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
/** Characters an object name cannot hold in a link. */
const NAME_FORBIDDEN_RE = /[\s\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}/%]/u;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY_RE = /^[0-9a-f]{24}$/;
const SORT_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;

function codePoints(value: string): number {
    let n = 0;
    for (const _ of value) n++;
    return n;
}

/** Text for display: invisible characters removed, trimmed, 1 to max code points. */
function displayText(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const clean = value.replace(INVISIBLE_RE, '').trim();
    if (!clean || codePoints(clean) > max) return undefined;
    return clean;
}

/**
 * RBAC objects take any name that fits in a URL path segment ('system:controller:x', 'edit@team').
 * The API requires a DNS-1123 subdomain for every other kind a link names, custom resources too.
 */
const PATH_SEGMENT_NAME_KINDS: ReadonlySet<string> = new Set(['Role', 'ClusterRole', 'RoleBinding', 'ClusterRoleBinding']);

/** An object name as the API accepts it for the kind of this view. Anything else cannot be an identity. */
function objectName(value: unknown, view: string): string | undefined {
    if (typeof value !== 'string') return undefined;
    const kind = parseCrView(view) ? undefined : kindForView(view);
    if (!kind || !PATH_SEGMENT_NAME_KINDS.has(kind)) return isDnsSubdomain(value) ? value : undefined;
    if (value === '.' || value === '..') return undefined;
    if (NAME_FORBIDDEN_RE.test(value)) return undefined;
    const n = codePoints(value);
    return n >= 1 && n <= MAX_NAME_CHARS ? value : undefined;
}

function dnsLabel(value: unknown): string | undefined {
    return typeof value === 'string' && DNS_LABEL_RE.test(value) ? value : undefined;
}

function uuid(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const v = value.toLowerCase();
    return UUID_RE.test(v) ? v : undefined;
}

function hexKey(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const v = value.toLowerCase();
    return KEY_RE.test(v) ? v : undefined;
}

function isTarget(value: unknown): value is LinkTarget {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(TARGET_WIRE, value);
}

function isAction(value: unknown): value is LinkAction {
    return typeof value === 'string' && (LINK_ACTIONS as readonly string[]).includes(value);
}

function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function cleanCluster(value: unknown): LinkCluster {
    const src = record(value);
    const out: LinkCluster = { context: displayText(src.context, MAX_CONTEXT_CHARS) ?? '' };
    const serverKey = hexKey(src.serverKey);
    if (serverKey) out.serverKey = serverKey;
    const clusterKey = hexKey(src.clusterKey);
    if (clusterKey) out.clusterKey = clusterKey;
    const uid = uuid(src.uid);
    if (uid) out.uid = uid;
    return out;
}

function cleanNamespaces(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_NAMESPACES) return undefined;
    for (const ns of value) if (ns !== '*' && !dnsLabel(ns)) return undefined;
    return [...value];
}

function cleanSort(value: unknown): LinkSort | undefined {
    const src = record(value);
    const key = typeof src.key === 'string' && SORT_KEY_RE.test(src.key) ? src.key : undefined;
    const direction = src.direction === 'asc' || src.direction === 'desc' ? src.direction : undefined;
    return key && direction ? { key, direction } : undefined;
}

function givenKind(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The object of a view of this kind, or undefined when it does not pass. */
function cleanResource(value: unknown, kind: string, view: string): LinkResource | undefined {
    const src = record(value);
    const given = givenKind(src.kind);
    if (given !== undefined && given !== kind) return undefined;
    const name = objectName(src.name, view);
    if (!name) return undefined;
    const out: LinkResource = { kind, name };
    if (isNamespacedView(view)) {
        const ns = dnsLabel(src.namespace);
        if (!ns) return undefined;
        out.namespace = ns;
    }
    const uid = uuid(src.uid);
    if (uid) out.uid = uid;
    return out;
}

/** Every field rule except the size limit. The decoder runs this after reading a body. */
function cleanFields(input: LinkSpec): LinkSpec {
    const src = record(input);
    const cluster = cleanCluster(src.cluster);
    const target: LinkTarget = isTarget(src.target) ? src.target : 'context';
    if (target === 'context') return { target, cluster };

    const res = src.resource;
    let view = isLinkableView(src.view) ? src.view : undefined;
    // A tab names its object; the list of a built-in kind follows from the kind.
    if (!view && target === 'tab') view = viewForKind(givenKind(record(res).kind));
    if (!view) return { target: 'context', cluster };

    const out: LinkSpec = { target, cluster, view };
    const kind = kindForView(view);
    const resource = kind && res !== undefined ? cleanResource(res, kind, view) : undefined;

    if (target === 'view') {
        if (isNamespacedView(view)) {
            const namespaces = cleanNamespaces(src.namespaces);
            if (namespaces) out.namespaces = namespaces;
        }
        const sort = cleanSort(src.sort);
        if (sort) out.sort = sort;
        if (resource) out.resource = resource;
        return out;
    }

    // A tab needs an object and an action its kind has. Without them it is a link to the view.
    const action = resource && kind && isAction(src.action) && actionsForKind(kind, view).includes(src.action) ? src.action : undefined;
    if (!resource || !action) {
        out.target = 'view';
        if (resource) out.resource = resource;
        return out;
    }
    out.resource = resource;
    out.action = action;
    if (takesContainer(kind, action, view)) {
        const container = dnsLabel(src.container);
        if (container) out.container = container;
    }
    if (action === 'details' && typeof src.detailTab === 'string' && detailTabsForKind(kind, view).includes(src.detailTab)) {
        out.detailTab = src.detailTab;
    }
    return out;
}

/** The clean link and its payload. A link that would be too long loses its namespace selection. */
function prepare(input: LinkSpec): { link: LinkSpec; payload: string } {
    let link = cleanFields(input);
    let payload = encodePayload(link);
    if (payload.length > MAX_PAYLOAD_CHARS && link.namespaces) {
        const { namespaces: _, ...rest } = link;
        link = rest;
        payload = encodePayload(link);
    }
    // Cannot happen: without namespaces the largest link has 3021 payload characters.
    if (payload.length > MAX_PAYLOAD_CHARS) throw new Error('Kubikles link: payload too long');
    return { link, payload };
}

/**
 * A copy of the link with only the fields that pass their checks. Unknown fields are dropped.
 * A tab without an object or action becomes a view link; a view link without a view becomes a
 * context link. The encoder runs this before writing and the decoder runs the same field rules
 * after reading.
 */
export function sanitizeLink(input: LinkSpec): LinkSpec {
    return prepare(input).link;
}

// ---------------------------------------------------------------------------------------------
// What the sanitizer removed, for the copy side
// ---------------------------------------------------------------------------------------------

function present(value: unknown): boolean {
    if (value === undefined || value === null || value === '') return false;
    return !(Array.isArray(value) && value.length === 0);
}

function namespacesReason(input: LinkSpec, clean: LinkSpec): string {
    const ns = input.namespaces as unknown;
    if (!Array.isArray(ns)) return 'it is not a list';
    if (ns.length > MAX_NAMESPACES) return `more than ${MAX_NAMESPACES} namespaces`;
    if (ns.some(n => n !== '*' && !dnsLabel(n))) return 'a namespace name is not valid';
    if (clean.target !== 'view' || !clean.view) return 'only a list view keeps it';
    if (!isNamespacedView(clean.view)) return `${viewLabel(clean.view)} has no namespaces`;
    return 'the link would be too long';
}

function resourceReason(input: LinkSpec, clean: LinkSpec): string {
    const res = record(input.resource);
    const kind = kindForView(clean.view);
    if (!clean.view || !kind) return 'the object (the view lists no objects)';
    const given = givenKind(res.kind);
    if (given !== undefined && given !== kind) return `the object (a ${String(given)} is not shown in ${viewLabel(clean.view)})`;
    if (!objectName(res.name, clean.view)) return 'the object name';
    if (isNamespacedView(clean.view) && !dnsLabel(res.namespace)) return 'the object (its namespace is missing or not valid)';
    return 'the object';
}

/**
 * Short phrases for each field of input that clean lost or changed in a way the sender should
 * know about. Empty when nothing was removed.
 */
export function linkDrops(input: LinkSpec, clean: LinkSpec): string[] {
    const src = record(input) as Partial<LinkSpec>;
    const out: string[] = [];
    const cluster = record(src.cluster);
    if (present(cluster.context)) {
        if (!clean.cluster.context) out.push('the context name');
        else if (typeof cluster.context === 'string' && cluster.context.trim() !== clean.cluster.context) out.push('invisible or control characters in the context name');
    }
    if (present(cluster.serverKey) && !clean.cluster.serverKey) out.push('the API server key');
    if (present(cluster.clusterKey) && !clean.cluster.clusterKey) out.push('the cluster entry key');
    if (present(cluster.uid) && !clean.cluster.uid) out.push('the cluster UID');
    if (present(src.view) && !isLinkableView(src.view)) out.push(`the view (${viewLabel(String(src.view))} cannot be linked)`);
    else if (present(src.view) && clean.target === 'context' && src.target !== 'context') out.push('the view');

    if (present(src.namespaces) && !clean.namespaces) out.push(`the namespace selection (${namespacesReason(src as LinkSpec, clean)})`);
    if (present(src.sort) && !clean.sort) out.push('the sort order');

    if (present(src.resource) && !clean.resource) out.push(resourceReason(src as LinkSpec, clean));
    else if (clean.resource) {
        const res = record(src.resource);
        if (present(res.uid) && !clean.resource.uid) out.push('the object UID');
        if (present(res.namespace) && !clean.resource.namespace) out.push('the object namespace (the kind is not namespaced)');
    }

    if (src.target === 'tab' && clean.target !== 'tab') {
        const kind = clean.resource?.kind;
        if (clean.resource && kind && isAction(src.action)) {
            out.push(kind === 'Secret' && (src.action === 'edit' || src.action === 'details')
                ? `the ${ACTION_TEXT[src.action]} tab (a Secret link never opens its values)`
                : `the ${ACTION_TEXT[src.action]} tab (${kind} objects have no ${ACTION_TEXT[src.action]} tab in a link)`);
        } else if (clean.resource) {
            out.push('the tab (the link names no tab action)');
        } else {
            out.push('the tab (a tab link needs an object)');
        }
    } else if (clean.target === 'tab') {
        if (present(src.container) && !clean.container) out.push('the container name');
        if (present(src.detailTab) && !clean.detailTab) out.push('the details sub-tab');
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Binary body: tag byte, varint length, value.
// ---------------------------------------------------------------------------------------------

const utf8 = new TextEncoder();
const utf8d = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

class FrameError extends Error {
    constructor(readonly reason: 'corrupt' | 'newer', message: string) {
        super(message);
    }
}

const corrupt = (why: string) => new FrameError('corrupt', why);
const newer = (why: string) => new FrameError('newer', why);

class Writer {
    readonly bytes: number[] = [];
    private lastTag = 0;

    varint(n: number): void {
        if (!Number.isInteger(n) || n < 0 || n > MAX_VARINT) throw new Error('Kubikles link: length out of range');
        while (n >= 0x80) {
            this.bytes.push((n & 0x7f) | 0x80);
            n >>>= 7;
        }
        this.bytes.push(n);
    }

    field(tag: number, value: ArrayLike<number>): void {
        if (tag <= this.lastTag) throw new Error('Kubikles link: tags out of order');
        this.lastTag = tag;
        this.bytes.push(tag);
        this.varint(value.length);
        for (let i = 0; i < value.length; i++) this.bytes.push(value[i]);
    }
}

class Reader {
    pos = 0;
    constructor(private readonly data: Uint8Array) {}

    get done(): boolean {
        return this.pos >= this.data.length;
    }

    byte(): number {
        if (this.pos >= this.data.length) throw corrupt('truncated');
        return this.data[this.pos++];
    }

    /** Unsigned LEB128, minimal form, at most MAX_VARINT_BYTES bytes. */
    varint(): number {
        let n = 0;
        for (let i = 0; i < MAX_VARINT_BYTES; i++) {
            const b = this.byte();
            n |= (b & 0x7f) << (7 * i);
            if (!(b & 0x80)) {
                if (i > 0 && b === 0) throw corrupt('non-minimal varint');
                return n;
            }
        }
        throw corrupt('varint too long');
    }

    take(len: number): Uint8Array {
        if (this.pos + len > this.data.length) throw corrupt('truncated');
        const out = this.data.subarray(this.pos, this.pos + len);
        this.pos += len;
        return out;
    }
}

function hexBytes(hex: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
}

function bytesHex(b: Uint8Array): string {
    return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

function bytesUuid(b: Uint8Array): string {
    const hex = bytesHex(b);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function writeBody(s: LinkSpec): Uint8Array {
    const fields: Array<[number, ArrayLike<number>]> = [];
    const str = (tag: number, value: string | undefined) => {
        if (value) fields.push([tag, utf8.encode(value)]);
    };
    str(TAG.context, s.cluster.context);
    if (s.cluster.uid) fields.push([TAG.clusterUid, hexBytes(s.cluster.uid.replace(/-/g, ''))]);
    if (s.cluster.serverKey) fields.push([TAG.serverKey, hexBytes(s.cluster.serverKey)]);
    if (s.cluster.clusterKey) fields.push([TAG.clusterKey, hexBytes(s.cluster.clusterKey)]);
    str(TAG.view, s.view);
    fields.push([TAG.target, [TARGET_WIRE[s.target]]]);
    if (s.namespaces) {
        const list = new Writer();
        for (const ns of s.namespaces) {
            const b = utf8.encode(ns);
            list.varint(b.length);
            for (const x of b) list.bytes.push(x);
        }
        fields.push([TAG.namespaces, list.bytes]);
    }
    if (s.sort) fields.push([TAG.sort, [SORT_WIRE[s.sort.direction], ...utf8.encode(s.sort.key)]]);
    if (s.resource) {
        str(TAG.resourceNamespace, s.resource.namespace);
        str(TAG.resourceName, s.resource.name);
        if (s.resource.uid) fields.push([TAG.resourceUid, hexBytes(s.resource.uid.replace(/-/g, ''))]);
    }
    str(TAG.container, s.container);
    str(TAG.detailTab, s.detailTab);
    if (s.action) fields.push([TAG.action, [ACTION_WIRE[s.action]]]);
    const w = new Writer();
    for (const [tag, value] of fields.sort((a, b) => a[0] - b[0])) w.field(tag, value);
    return Uint8Array.from(w.bytes);
}

function text(value: Uint8Array): string {
    if (value.length === 0) throw corrupt('empty string field');
    try {
        return utf8d.decode(value);
    } catch {
        throw corrupt('invalid UTF-8');
    }
}

function fixed(value: Uint8Array, len: number): Uint8Array {
    if (value.length !== len) throw corrupt('wrong field length');
    return value;
}

function enumValue<T>(value: Uint8Array, map: ReadonlyMap<number, T>): T {
    if (value.length !== 1) throw corrupt('wrong field length');
    if (value[0] === 0) throw corrupt('enum value 0');
    const v = map.get(value[0]);
    if (v === undefined) throw newer('unknown enum value');
    return v;
}

function textList(value: Uint8Array): string[] {
    if (value.length === 0) throw corrupt('empty list');
    const r = new Reader(value);
    const out: string[] = [];
    while (!r.done) out.push(text(r.take(r.varint())));
    return out;
}

function readBody(body: Uint8Array): LinkSpec {
    const r = new Reader(body);
    const cluster: Record<string, unknown> = {};
    const raw: Record<string, unknown> = { cluster };
    let resource: Record<string, unknown> | undefined;
    let lastTag = 0;
    while (!r.done) {
        const tag = r.byte();
        if (tag === 0) throw corrupt('tag 0');
        if (tag <= lastTag) throw corrupt('tag repeated or out of order');
        lastTag = tag;
        const value = r.take(r.varint());
        switch (tag) {
            case TAG.context: cluster.context = text(value); break;
            case TAG.serverKey: cluster.serverKey = bytesHex(fixed(value, KEY_BYTES)); break;
            case TAG.clusterKey: cluster.clusterKey = bytesHex(fixed(value, KEY_BYTES)); break;
            case TAG.clusterUid: cluster.uid = bytesUuid(fixed(value, UID_BYTES)); break;
            case TAG.target: raw.target = enumValue(value, TARGET_BY_WIRE); break;
            case TAG.view: raw.view = text(value); break;
            case TAG.namespaces: raw.namespaces = textList(value); break;
            case TAG.sort:
                if (value.length < 2) throw corrupt('short sort field');
                raw.sort = { direction: enumValue(value.subarray(0, 1), SORT_BY_WIRE), key: text(value.subarray(1)) };
                break;
            case TAG.resourceNamespace: (resource ??= {}).namespace = text(value); break;
            case TAG.resourceName: (resource ??= {}).name = text(value); break;
            case TAG.resourceUid: (resource ??= {}).uid = bytesUuid(fixed(value, UID_BYTES)); break;
            case TAG.action: raw.action = enumValue(value, ACTION_BY_WIRE); break;
            case TAG.container: raw.container = text(value); break;
            case TAG.detailTab: raw.detailTab = text(value); break;
            default:
                // A field from a newer Kubikles. A critical one changes the meaning: refuse the link.
                if (tag >= CRITICAL_TAG) throw newer('unknown critical tag');
                break;
        }
    }
    if (raw.target === undefined) throw corrupt('no target');
    if (resource) raw.resource = resource;
    return cleanFields(raw as unknown as LinkSpec);
}

// ---------------------------------------------------------------------------------------------
// Frame: [version][flags][stored body][CRC-32 big-endian over version, flags and stored body]
// ---------------------------------------------------------------------------------------------

/**
 * The payload of a clean link. The body is stored raw when DEFLATE fails or does not make it
 * shorter. The CRC covers the stored bytes (the compressed bytes when the body is compressed).
 */
function encodePayload(link: LinkSpec): string {
    const body = writeBody(link);
    let stored = body;
    let flags = 0;
    try {
        const packed = deflateRaw(body);
        if (packed.length < body.length) {
            stored = packed;
            flags = FLAG_DEFLATE;
        }
    } catch {
        // DEFLATE refused the input: store the body as it is.
    }
    const frame = new Uint8Array(2 + stored.length + 4);
    frame[0] = LINK_VERSION;
    frame[1] = flags;
    frame.set(stored, 2);
    const end = 2 + stored.length;
    const sum = crc32(frame.subarray(0, end));
    frame[end] = sum >>> 24;
    frame[end + 1] = (sum >>> 16) & 0xff;
    frame[end + 2] = (sum >>> 8) & 0xff;
    frame[end + 3] = sum & 0xff;
    // Base62 drops leading zero bytes, so the version byte must not be 0.
    if (frame[0] < 1) throw new Error('Kubikles link: version byte must be at least 1');
    return encodeBase62(frame);
}

const MESSAGE = {
    none: 'The clipboard holds no Kubikles link.',
    incomplete: 'The Kubikles link on the clipboard is cut off: its _END marker is missing. Copy the whole link.',
    newer: 'The Kubikles link comes from a newer Kubikles. Update Kubikles to open it.',
    checksum: 'The Kubikles link is damaged: its checksum does not match. Copy it again.',
    damaged: 'The Kubikles link is damaged. Copy it again.',
} as const;

const fail = (reason: ParseFailure, message: string): ParseResult => ({ ok: false, reason, message });

function decodePayload(payload: string): ParseResult {
    if (payload.length < MIN_PAYLOAD_CHARS || payload.length > MAX_PAYLOAD_CHARS) return fail('corrupt', MESSAGE.damaged);
    let bytes: Uint8Array;
    try {
        bytes = decodeBase62(payload);
    } catch {
        return fail('corrupt', MESSAGE.damaged);
    }
    // 1. The version byte, before anything else.
    const version = bytes[0] ?? 0;
    if (version === 0) return fail('corrupt', MESSAGE.damaged);
    if (version > LINK_VERSION) return fail('newer', MESSAGE.newer);
    if (bytes.length < 2 + 4) return fail('corrupt', MESSAGE.damaged);
    // 2. The flags.
    const flags = bytes[1];
    if (flags & ~KNOWN_FLAGS) return fail('newer', MESSAGE.newer);
    // 3. The CRC-32, big-endian, in the last four bytes.
    const end = bytes.length - 4;
    const expected = ((bytes[end] << 24) | (bytes[end + 1] << 16) | (bytes[end + 2] << 8) | bytes[end + 3]) >>> 0;
    if (crc32(bytes.subarray(0, end)) !== expected) return fail('corrupt', MESSAGE.checksum);
    try {
        const stored = bytes.subarray(2, end);
        const body = flags & FLAG_DEFLATE ? inflateRaw(stored, MAX_BODY_BYTES) : stored;
        return { ok: true, link: readBody(body) };
    } catch (err) {
        if (err instanceof FrameError && err.reason === 'newer') return fail('newer', MESSAGE.newer);
        return fail('corrupt', MESSAGE.damaged);
    }
}

// ---------------------------------------------------------------------------------------------
// Visible form
// ---------------------------------------------------------------------------------------------

const MARKER_WORD = LINK_PREFIX.split('_')[0];
/** Characters that chat apps and editors put into a link: whitespace, invisible characters, Markdown escapes, quote marks, hyphenation. */
const NOISE = '[\\s\\p{Cc}\\p{Cf}\\\\>-]{0,16}';
const MARKER_RE = new RegExp([...MARKER_WORD].join(NOISE), 'gu');
const FULL_RE = new RegExp(`^${LINK_PREFIX}_([A-Za-z0-9]{1,${MAX_LABEL_CHARS}})_([0-9A-Za-z]{${MIN_PAYLOAD_CHARS},${MAX_PAYLOAD_CHARS}})_${LINK_SUFFIX}`);
const MAX_LINK_CHARS = LINK_PREFIX.length + 1 + MAX_LABEL_CHARS + 1 + MAX_PAYLOAD_CHARS + 1 + LINK_SUFFIX.length;
/** Raw text after a marker that the cleaner looks at: a full link plus as much noise. */
const CLEAN_WINDOW = 2 * MAX_LINK_CHARS;

/** Removes what chat apps and editors add to a link. Runs only on a window after a marker. */
function cleanWindow(raw: string): string {
    return raw
        .replace(/\r\n?|[\u2028\u2029]/g, '\n')
        .replace(/[\p{Cf}]|[^\P{Cc}\t\n]/gu, '')
        .replace(/\n[ \t]*(?:>[ \t]*)+/g, '\n')
        .replace(/-[ \t]*\n/g, '')
        .replace(/\\_/g, '_')
        .replace(/\s+/g, '');
}

const SEVERITY: Record<ParseFailure, number> = { none: 0, incomplete: 1, corrupt: 2, newer: 3 };

/** Why a cleaned window that does not hold a complete link fails. */
function incompleteReason(window: string): ParseResult {
    if (!window.startsWith(`${LINK_PREFIX}_`)) return fail('none', MESSAGE.none);
    if (window.includes(`_${LINK_SUFFIX}`, LINK_PREFIX.length)) return fail('corrupt', MESSAGE.damaged);
    return fail('incomplete', MESSAGE.incomplete);
}

/**
 * The most complete-looking candidates parseLink decodes. Each decode can inflate up to
 * MAX_BODY_BYTES, so this limit bounds the work for a clipboard full of hostile links.
 */
export const MAX_DECODE_ATTEMPTS = 16;

/**
 * Finds a link in free text (a chat message, a document). It reads the first 64 KiB, tries
 * the candidates in order (at most MAX_DECODE_ATTEMPTS full decodes), and returns the first
 * that parses. Without one it returns the most specific failure: newer, then damaged, then cut off.
 */
export function parseLink(input: string | null | undefined): ParseResult {
    if (typeof input !== 'string' || input === '') return fail('none', MESSAGE.none);
    const text = input.length > MAX_CLIPBOARD_CHARS ? input.slice(0, MAX_CLIPBOARD_CHARS) : input;
    const starts = Array.from(text.matchAll(MARKER_RE), m => m.index ?? 0);
    let best: ParseResult = fail('none', MESSAGE.none);
    let attempts = 0;
    for (let i = 0; i < starts.length && attempts < MAX_DECODE_ATTEMPTS; i++) {
        // Each window ends at the next marker, so the cleaner reads each character at most once.
        const end = Math.min(starts[i] + CLEAN_WINDOW, i + 1 < starts.length ? starts[i + 1] : text.length);
        const window = cleanWindow(text.slice(starts[i], end));
        const m = FULL_RE.exec(window);
        let result: ParseResult;
        if (m) {
            attempts++;
            result = decodePayload(m[2]);
        } else {
            result = incompleteReason(window);
        }
        if (result.ok) return result;
        if (!best.ok && SEVERITY[result.reason] > SEVERITY[best.reason]) best = result;
    }
    return best;
}

function pascal(value: string): string {
    return value.split(/[^A-Za-z0-9]+/).filter(Boolean).map(p => p[0].toUpperCase() + p.slice(1)).join('');
}

function labelOf(s: LinkSpec): string {
    let label: string;
    if (s.target === 'context') label = 'Context';
    else if (s.target === 'tab' && s.resource?.kind && s.action) {
        const action = pascal(ACTION_TEXT[s.action]);
        label = pascal(s.resource.kind).slice(0, MAX_LABEL_CHARS - action.length) + action;
    } else label = pascal(viewLabel(s.view));
    // The label never holds the marker word, so a link has exactly one marker.
    label = label.replace(new RegExp(MARKER_WORD, 'g'), 'Kubikles').slice(0, MAX_LABEL_CHARS);
    return label || 'Link';
}

/** The readable label inside the link: PodLogs, Deployments, Context. Letters and digits only. */
export function linkLabel(link: LinkSpec): string {
    return labelOf(sanitizeLink(link));
}

/** The link text and what the sanitizer removed from the input. */
export function buildLink(input: LinkSpec): { text: string; link: LinkSpec; drops: string[] } {
    const { link, payload } = prepare(input);
    return { text: `${LINK_PREFIX}_${labelOf(link)}_${payload}_${LINK_SUFFIX}`, link, drops: linkDrops(input, link) };
}

export function encodeLink(input: LinkSpec): string {
    const { link, payload } = prepare(input);
    return `${LINK_PREFIX}_${labelOf(link)}_${payload}_${LINK_SUFFIX}`;
}

// ---------------------------------------------------------------------------------------------
// Description for people
// ---------------------------------------------------------------------------------------------

const MAX_LISTED_NAMESPACES = 8;

function resourceText(r: LinkResource): string {
    return r.namespace ? `${r.namespace}/${r.name}` : r.name;
}

function namespacesText(ns: string[] | undefined): string {
    if (!ns) return '';
    if (ns.includes('*')) return ' in all namespaces';
    const listed = ns.slice(0, MAX_LISTED_NAMESPACES).join(', ');
    const more = ns.length > MAX_LISTED_NAMESPACES ? ` and ${ns.length - MAX_LISTED_NAMESPACES} more` : '';
    return ` in ${listed}${more}`;
}

function capitalize(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
}

function describeClean(s: LinkSpec): string {
    const on = s.cluster.context ? ` on ${s.cluster.context}` : '';
    if (s.target === 'context') return s.cluster.context ? `Context ${s.cluster.context}` : 'A context without a name';
    if (s.target === 'tab' && s.resource?.kind && s.action) {
        const extra = s.container ? ` (container ${s.container})` : s.detailTab ? ` (${capitalize(s.detailTab)} tab)` : '';
        return `${s.resource.kind} ${resourceText(s.resource)}: ${ACTION_TEXT[s.action]}${extra}${on}`;
    }
    const row = s.resource ? ` at ${resourceText(s.resource)}` : '';
    const sort = s.sort ? `, sorted by ${s.sort.key} (${s.sort.direction === 'desc' ? 'descending' : 'ascending'})` : '';
    return `${viewLabel(s.view)}${row}${namespacesText(s.namespaces)}${sort}${on}`;
}

/** One line that says what the link opens, for toasts and tooltips. It describes the sanitized link. */
export function describeLink(link: LinkSpec): string {
    return describeClean(sanitizeLink(link));
}
