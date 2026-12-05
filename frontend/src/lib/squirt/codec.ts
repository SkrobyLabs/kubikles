/**
 * Squirt: a Kubikles link. It describes a place in the UI (a context, a view, a row of a list,
 * a bottom tab) so another Kubikles can go to the same place. It is encoded, not encrypted.
 *
 * Visible form:   KUBIKLES_LINK_<Label>_<payload>_END
 *   - Only letters, digits and underscores: one double-click selects it in any editor or chat.
 *   - KUBIKLES_LINK_ starts it and _END ends it, so a person sees when it was cut.
 *   - Label is a readable hint (PodLogs, Deployments, Context). The decoder ignores it.
 *   - payload is base62 of: version byte, flags byte, body (raw DEFLATE when that is smaller),
 *     CRC-32 of the bytes before it.
 *
 * The body is a list of tagged fields. Each field holds one identity or view parameter that
 * passed the checks in sanitizeSquirt. No field can hold object content: no Secret data, no
 * YAML, no log lines, no terminal text, no tokens or credentials.
 */

import { encodeBase62, decodeBase62 } from './base62';
import { crc32 } from './crc32';
import { deflateRaw, inflateRaw } from './deflate';

export const SQUIRT_PREFIX = 'KUBIKLES_LINK';
export const SQUIRT_SUFFIX = 'END';
export const SQUIRT_VERSION = 1;

export type SquirtAction = 'details' | 'edit' | 'deps' | 'logs' | 'shell' | 'files';
export type SquirtTarget = 'context' | 'view' | 'tab';

export interface SquirtCluster {
    /** Context name on the sharer's machine. */
    context: string;
    /** Cluster entry name of the kubeconfig (an EKS ARN, a GKE id, an AKS name). */
    cluster?: string;
    /** API server URL without credentials, query or fragment. */
    server?: string;
    /** UID of the kube-system namespace: the identity of the cluster itself. */
    uid?: string;
}

export interface SquirtResource {
    kind?: string;
    namespace?: string;
    name: string;
    uid?: string;
}

export interface Squirt {
    target: SquirtTarget;
    cluster: SquirtCluster;
    /** Main view id (activeView): 'pods', 'metrics-overview', 'cr:group:version:plural:Kind:true'. */
    view?: string;
    /** Namespace selection of the view ('*' is all namespaces). */
    namespaces?: string[];
    search?: string;
    sort?: { key: string; direction: 'asc' | 'desc' };
    /** The row of the list (target 'view') or the object of the tab (target 'tab'). */
    resource?: SquirtResource;
    action?: SquirtAction;
    container?: string;
    detailTab?: string;
}

export type ParseFailure = 'none' | 'incomplete' | 'corrupt' | 'newer';

export type ParseResult =
    | { ok: true; squirt: Squirt; text: string }
    | { ok: false; reason: ParseFailure; message: string };

// ---------------------------------------------------------------------------------------------
// Field checks. Every value is checked against a pattern that admits identities only.
// ---------------------------------------------------------------------------------------------

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/;
const KIND_RE = /^[A-Za-z][A-Za-z0-9]{0,62}$/;
const VIEW_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const CR_VIEW_RE = /^cr:[A-Za-z0-9.-]{0,253}:[A-Za-z0-9.-]{1,63}:[a-z0-9.-]{1,253}:[A-Za-z][A-Za-z0-9]{0,62}:(true|false)$/;
const SORT_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const SUBTAB_RE = /^[A-Za-z0-9_-]{1,32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS: SquirtAction[] = ['details', 'edit', 'deps', 'logs', 'shell', 'files'];
const TARGETS: SquirtTarget[] = ['context', 'view', 'tab'];
const MAX_NAMESPACES = 64;

function text(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    // eslint-disable-next-line no-control-regex
    const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!clean) return undefined;
    return clean.length > max ? undefined : clean;
}

function match(value: unknown, re: RegExp): string | undefined {
    return typeof value === 'string' && re.test(value) ? value : undefined;
}

function uuid(value: unknown): string | undefined {
    return typeof value === 'string' && UUID_RE.test(value) ? value.toLowerCase() : undefined;
}

/** The API server URL without user info, query or fragment. Only http and https. */
export function sanitizeServer(value: unknown): string | undefined {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        return undefined;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const path = url.pathname.replace(/\/+$/, '');
    const out = `${url.protocol}//${url.host}${path}`;
    return out.length > 256 ? undefined : out;
}

function view(value: unknown): string | undefined {
    return match(value, VIEW_RE) ?? match(value, CR_VIEW_RE);
}

/**
 * A copy of the squirt with only the fields that pass their checks. Unknown fields are dropped.
 * The encoder runs this before writing and the decoder runs it after reading.
 */
export function sanitizeSquirt(input: Squirt): Squirt {
    const target = TARGETS.includes(input?.target) ? input.target : 'view';
    const context = text(input?.cluster?.context, 253) ?? '';
    const cluster: SquirtCluster = { context };
    const clusterName = text(input?.cluster?.cluster, 256);
    if (clusterName) cluster.cluster = clusterName;
    const server = sanitizeServer(input?.cluster?.server);
    if (server) cluster.server = server;
    const cuid = uuid(input?.cluster?.uid);
    if (cuid) cluster.uid = cuid;

    const out: Squirt = { target, cluster };
    if (target === 'context') return out;

    const v = view(input.view);
    if (v) out.view = v;
    if (Array.isArray(input.namespaces) && input.namespaces.length > 0 && input.namespaces.length <= MAX_NAMESPACES) {
        const ns = input.namespaces.filter(n => n === '*' || NAME_RE.test(n));
        if (ns.length === input.namespaces.length) out.namespaces = ns;
    }
    const search = text(input.search, 256);
    if (search) out.search = search;
    const sortKey = match(input.sort?.key, SORT_KEY_RE);
    if (sortKey) out.sort = { key: sortKey, direction: input.sort?.direction === 'desc' ? 'desc' : 'asc' };

    const name = match(input.resource?.name, NAME_RE);
    if (name) {
        const res: SquirtResource = { name };
        const kind = match(input.resource?.kind, KIND_RE);
        if (kind) res.kind = kind;
        const ns = match(input.resource?.namespace, NAME_RE);
        if (ns) res.namespace = ns;
        const ruid = uuid(input.resource?.uid);
        if (ruid) res.uid = ruid;
        out.resource = res;
    }
    if (target === 'tab') {
        if (input.action && ACTIONS.includes(input.action)) out.action = input.action;
        const container = match(input.container, NAME_RE);
        if (container) out.container = container;
        const sub = match(input.detailTab, SUBTAB_RE);
        if (sub) out.detailTab = sub;
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Binary body: tag byte, varint length, value.
// ---------------------------------------------------------------------------------------------

const T_CONTEXT = 1, T_CLUSTER = 2, T_SERVER = 3, T_CLUSTER_UID = 4;
const T_TARGET = 10, T_VIEW = 11, T_NAMESPACES = 12, T_SEARCH = 13, T_SORT = 14;
const T_RES_KIND = 20, T_RES_NS = 21, T_RES_NAME = 22, T_RES_UID = 23;
const T_ACTION = 30, T_CONTAINER = 31, T_SUBTAB = 32;

const FLAG_DEFLATE = 1;

const utf8 = new TextEncoder();
const utf8d = new TextDecoder('utf-8', { fatal: true });

class Writer {
    readonly bytes: number[] = [];

    varint(n: number): void {
        while (n >= 0x80) {
            this.bytes.push((n & 0x7f) | 0x80);
            n >>>= 7;
        }
        this.bytes.push(n);
    }

    field(tag: number, value: Uint8Array | number[]): void {
        this.bytes.push(tag);
        this.varint(value.length);
        for (const b of value) this.bytes.push(b);
    }

    str(tag: number, value: string | undefined): void {
        if (value !== undefined) this.field(tag, utf8.encode(value));
    }
}

class Reader {
    pos = 0;
    constructor(private readonly data: Uint8Array) {}

    get done(): boolean {
        return this.pos >= this.data.length;
    }

    byte(): number {
        if (this.pos >= this.data.length) throw new Error('truncated');
        return this.data[this.pos++];
    }

    varint(): number {
        let n = 0;
        for (let shift = 0; shift < 28; shift += 7) {
            const b = this.byte();
            n |= (b & 0x7f) << shift;
            if (!(b & 0x80)) return n >>> 0;
        }
        throw new Error('varint too long');
    }

    take(len: number): Uint8Array {
        if (this.pos + len > this.data.length) throw new Error('truncated');
        const out = this.data.subarray(this.pos, this.pos + len);
        this.pos += len;
        return out;
    }
}

function uuidBytes(id: string): number[] {
    const hex = id.replace(/-/g, '');
    const out: number[] = [];
    for (let i = 0; i < 32; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
}

function bytesUuid(b: Uint8Array): string | undefined {
    if (b.length !== 16) return undefined;
    const hex = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function writeBody(s: Squirt): Uint8Array {
    const w = new Writer();
    w.str(T_CONTEXT, s.cluster.context);
    w.str(T_CLUSTER, s.cluster.cluster);
    w.str(T_SERVER, s.cluster.server);
    if (s.cluster.uid) w.field(T_CLUSTER_UID, uuidBytes(s.cluster.uid));
    w.field(T_TARGET, [TARGETS.indexOf(s.target)]);
    w.str(T_VIEW, s.view);
    if (s.namespaces) {
        const list = new Writer();
        list.varint(s.namespaces.length);
        for (const ns of s.namespaces) {
            const b = utf8.encode(ns);
            list.varint(b.length);
            list.bytes.push(...b);
        }
        w.field(T_NAMESPACES, list.bytes);
    }
    w.str(T_SEARCH, s.search);
    if (s.sort) w.field(T_SORT, [s.sort.direction === 'desc' ? 1 : 0, ...utf8.encode(s.sort.key)]);
    if (s.resource) {
        w.str(T_RES_KIND, s.resource.kind);
        w.str(T_RES_NS, s.resource.namespace);
        w.str(T_RES_NAME, s.resource.name);
        if (s.resource.uid) w.field(T_RES_UID, uuidBytes(s.resource.uid));
    }
    if (s.action) w.field(T_ACTION, [ACTIONS.indexOf(s.action)]);
    w.str(T_CONTAINER, s.container);
    w.str(T_SUBTAB, s.detailTab);
    return Uint8Array.from(w.bytes);
}

function readBody(body: Uint8Array): Squirt {
    const r = new Reader(body);
    const raw: any = { cluster: {}, resource: {} };
    while (!r.done) {
        const tag = r.byte();
        const value = r.take(r.varint());
        const str = () => utf8d.decode(value);
        switch (tag) {
            case T_CONTEXT: raw.cluster.context = str(); break;
            case T_CLUSTER: raw.cluster.cluster = str(); break;
            case T_SERVER: raw.cluster.server = str(); break;
            case T_CLUSTER_UID: raw.cluster.uid = bytesUuid(value); break;
            case T_TARGET: raw.target = TARGETS[value[0]]; break;
            case T_VIEW: raw.view = str(); break;
            case T_NAMESPACES: {
                const lr = new Reader(value);
                const count = lr.varint();
                const list: string[] = [];
                for (let i = 0; i < count; i++) list.push(utf8d.decode(lr.take(lr.varint())));
                raw.namespaces = list;
                break;
            }
            case T_SEARCH: raw.search = str(); break;
            case T_SORT: raw.sort = { direction: value[0] === 1 ? 'desc' : 'asc', key: utf8d.decode(value.subarray(1)) }; break;
            case T_RES_KIND: raw.resource.kind = str(); break;
            case T_RES_NS: raw.resource.namespace = str(); break;
            case T_RES_NAME: raw.resource.name = str(); break;
            case T_RES_UID: raw.resource.uid = bytesUuid(value); break;
            case T_ACTION: raw.action = ACTIONS[value[0]]; break;
            case T_CONTAINER: raw.container = str(); break;
            case T_SUBTAB: raw.detailTab = str(); break;
            default: break; // A field from a newer version: skip it.
        }
    }
    if (!raw.target) throw new Error('no target');
    return sanitizeSquirt(raw as Squirt);
}

// ---------------------------------------------------------------------------------------------
// Visible form
// ---------------------------------------------------------------------------------------------

const ACTION_LABEL: Record<SquirtAction, string> = {
    details: 'Details', edit: 'Yaml', deps: 'Deps', logs: 'Logs', shell: 'Shell', files: 'Files',
};

function pascal(value: string): string {
    return value.split(/[^A-Za-z0-9]+/).filter(Boolean).map(p => p[0].toUpperCase() + p.slice(1)).join('');
}

/** The readable label inside the squirt: PodLogs, Deployments, Context. Letters and digits only. */
export function squirtLabel(s: Squirt): string {
    let label = 'View';
    if (s.target === 'context') label = 'Context';
    else if (s.target === 'tab' && s.resource?.kind && s.action) label = s.resource.kind + ACTION_LABEL[s.action];
    else if (s.view?.startsWith('cr:')) label = (s.view.split(':')[4] || 'Custom') + 'List';
    else if (s.view) label = pascal(s.view);
    label = label.replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
    return label || 'View';
}

export function encodeSquirt(input: Squirt): string {
    const s = sanitizeSquirt(input);
    const body = writeBody(s);
    const packed = deflateRaw(body);
    const useDeflate = packed.length < body.length;
    const stored = useDeflate ? packed : body;
    const head = Uint8Array.from([SQUIRT_VERSION, useDeflate ? FLAG_DEFLATE : 0, ...stored]);
    const sum = crc32(head);
    const all = Uint8Array.from([...head, (sum >>> 24) & 0xff, (sum >>> 16) & 0xff, (sum >>> 8) & 0xff, sum & 0xff]);
    return `${SQUIRT_PREFIX}_${squirtLabel(s)}_${encodeBase62(all)}_${SQUIRT_SUFFIX}`;
}

const FULL_RE = /KUBIKLES_LINK_([A-Za-z0-9]{1,40})_([0-9A-Za-z]{8,})_END/;

function decodePayload(payload: string): ParseResult {
    let bytes: Uint8Array;
    try {
        bytes = decodeBase62(payload);
    } catch {
        return { ok: false, reason: 'corrupt', message: 'The Kubikles link contains invalid characters.' };
    }
    if (bytes.length < 7) return { ok: false, reason: 'corrupt', message: 'The Kubikles link is too short.' };
    const head = bytes.subarray(0, bytes.length - 4);
    const tail = bytes.subarray(bytes.length - 4);
    const expected = ((tail[0] << 24) | (tail[1] << 16) | (tail[2] << 8) | tail[3]) >>> 0;
    if (crc32(head) !== expected) {
        return { ok: false, reason: 'corrupt', message: 'The Kubikles link is damaged: its checksum does not match. Copy it again.' };
    }
    if (head[0] > SQUIRT_VERSION) {
        return { ok: false, reason: 'newer', message: 'The Kubikles link comes from a newer Kubikles. Update Kubikles to open it.' };
    }
    try {
        const stored = head.subarray(2);
        const body = head[1] & FLAG_DEFLATE ? inflateRaw(stored) : stored;
        return { ok: true, squirt: readBody(body), text: '' };
    } catch {
        return { ok: false, reason: 'corrupt', message: 'The Kubikles link could not be read.' };
    }
}

/**
 * Finds a squirt in free text (a chat message, a document). The first complete squirt wins.
 * Line breaks or spaces that a chat app put inside the squirt are tolerated.
 */
export function parseSquirt(input: string | null | undefined): ParseResult {
    if (!input || !input.includes(SQUIRT_PREFIX)) {
        const squeezed = input ? input.replace(/\s+/g, '') : '';
        if (!squeezed.includes(SQUIRT_PREFIX)) {
            return { ok: false, reason: 'none', message: 'The clipboard holds no Kubikles link.' };
        }
    }
    const attempts = [input as string, (input as string).replace(/\s+/g, '')];
    for (const candidate of attempts) {
        const m = FULL_RE.exec(candidate);
        if (!m) continue;
        const result = decodePayload(m[2]);
        if (result.ok) return { ...result, text: m[0] };
        return result;
    }
    return {
        ok: false,
        reason: 'incomplete',
        message: 'The Kubikles link on the clipboard is cut off: its _END marker is missing. Copy the whole link.',
    };
}

// ---------------------------------------------------------------------------------------------
// Description for people
// ---------------------------------------------------------------------------------------------

const ACTION_TEXT: Record<SquirtAction, string> = {
    details: 'details', edit: 'YAML', deps: 'dependencies', logs: 'logs', shell: 'shell', files: 'files',
};

function resourceText(r: SquirtResource): string {
    const where = r.namespace ? `${r.namespace}/${r.name}` : r.name;
    return r.kind ? `${r.kind} ${where}` : where;
}

/** The list a view id shows, for messages: "Pods list", "Widget list". */
export function viewText(viewId: string | undefined): string {
    if (!viewId) return 'current view';
    const name = viewId.startsWith('cr:') ? viewId.split(':')[4] || 'custom resource' : viewId.replace(/-/g, ' ');
    return `${name.charAt(0).toUpperCase()}${name.slice(1)} list`;
}

/** One line that says what the squirt opens, for toasts and tooltips. */
export function describeSquirt(s: Squirt): string {
    const on = s.cluster.context ? ` on ${s.cluster.context}` : '';
    if (s.target === 'context') return `Context ${s.cluster.context || '(unknown)'}`;
    if (s.target === 'tab' && s.resource) {
        const action = s.action ? ACTION_TEXT[s.action] : 'details';
        const extra = s.container ? ` (container ${s.container})` : s.detailTab ? ` (${s.detailTab} tab)` : '';
        return `${resourceText(s.resource)}: ${action}${extra}${on}`;
    }
    const list = viewText(s.view);
    if (s.resource) return `${list} at ${resourceText({ ...s.resource, kind: undefined })}${on}`;
    const ns = s.namespaces;
    const scope = !ns || ns.includes('*') ? '' : ns.length === 1 ? ` in ${ns[0]}` : ` in ${ns.length} namespaces`;
    return `${list}${scope}${on}`;
}
