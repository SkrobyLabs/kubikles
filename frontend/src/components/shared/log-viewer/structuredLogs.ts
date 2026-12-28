import { parseLogPrefix, stripAnsiCodes } from './logUtils';

/** A view over an existing entry. The stream keeps its original content, id and timestamp. */
export interface LogEntry {
    content: string;
    timestamp?: string;
    // Batch snapshots supply the source directly. Merged live streams use a prefix instead.
    namespace?: string;
    podName?: string;
    container?: string;
}

export interface LogSources {
    pod?: string;
    container?: string;
    allPods?: boolean;
    qualifyPods?: boolean;
    allContainers?: boolean;
    podContainerMap?: Record<string, readonly string[]>;
}

export interface LogRecord {
    payload: string;
    prefix?: string;
    fields: Map<string, string>;
    /** The actual names of application fields represented by a built-in column. */
    aliases: Map<string, string>;
    /** Composite values are available for inspection without expanding arrays into columns. */
    composite?: Set<string>;
    limited: boolean;
}

export type ReadLog = (entry: LogEntry) => LogRecord;
export interface FieldFilter { key: string; value: string }

const MAX_PARSE_LENGTH = 128 * 1024;
const MAX_FIELDS = 128;
const MAX_DEPTH = 6;
export const MAX_FIELD_NAME = 256;
export const SAMPLE_LINES = 256;
const MAX_CATALOG = 256;
const MAX_CACHE = 768;
const MAX_CACHE_CHARS = 2 * 1024 * 1024;

// @-prefixed keys belong only to the viewer. Escape punctuation instead of conflating
// {"request.status":...} and {"request":{"status":...}} or interpreting paths as JS.
function pathFor(prefix: string, key: string): string {
    if (!/^[a-zA-Z_][\w-]*$/.test(key)) return prefix + JSON.stringify([key]);
    return prefix ? `${prefix}.${key}` : key;
}

function parseLogfmt(text: string): Record<string, string> | null {
    if (!text.includes('=')) return null;
    const token = /([a-zA-Z_][\w.-]*)=("(?:[^"\\]|\\.)*"|[^\s"]*)(?:\s+|$)/y;
    const values = Object.create(null);
    let count = 0;
    while (token.lastIndex < text.length) {
        const m = token.exec(text);
        if (!m || m[1] in values || ++count > MAX_FIELDS) return null;
        values[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    }
    return count >= 2 ? values : null;
}

function parseObject(text: string): Record<string, unknown> {
    // JSON.parse can silently round a long numeric identifier. New webviews expose the
    // original number token. Older engines can still show the unmodified input as text.
    if (!/[:,\[]\s*-?\d{16}/.test(text)) return JSON.parse(text);
    return JSON.parse(text, (_key, value, context?: { source?: string }) => {
        if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
            if (!context?.source) throw new Error('Unsafe integer');
            return context.source;
        }
        return value;
    });
}

function addFields(record: LogRecord, object: Record<string, unknown>, prefix = '', depth = 0): void {
    for (const key of Object.keys(object)) {
        if (record.fields.size >= MAX_FIELDS) {
            record.limited = true;
            break;
        }
        const path = pathFor(prefix, key);
        if (path.length > MAX_FIELD_NAME) {
            record.limited = true;
            continue;
        }
        const value = object[key];
        if (value && typeof value === 'object' && !Array.isArray(value) && depth < MAX_DEPTH && Object.keys(value).length) {
            addFields(record, value as Record<string, unknown>, path, depth + 1);
        } else {
            if (value && typeof value === 'object') (record.composite ??= new Set()).add(path);
            record.fields.set(path, typeof value === 'string' ? stripAnsiCodes(value) : JSON.stringify(value));
        }
    }
}

const ALIASES: Record<string, string[]> = {
    '@message': ['message', 'msg', 'Message', 'body', 'log', '@m'],
    '@level': ['level', 'severity', 'lvl', 'Level', 'Severity', 'severityText', '@l'],
    '@source': ['source', 'logger', 'SourceContext', 'logger_name'],
    '@appTime': ['timestamp', 'time', 'ts', '@timestamp', '@t'],
};

export function decodeLog(entry: LogEntry, sources: LogSources): LogRecord {
    const merged = !entry.podName && (sources.allPods || sources.allContainers);
    const prefix = merged ? parseLogPrefix(entry.content) : null;
    const payload = prefix?.rest ?? entry.content;
    const plain = payload.includes('\x1b') ? stripAnsiCodes(payload) : payload;
    const record: LogRecord = { payload, fields: new Map(), aliases: new Map(), limited: false };
    if (prefix) record.prefix = entry.content.slice(0, entry.content.length - payload.length);
    const { fields, aliases } = record;
    let format = 'Text';
    if (plain.length <= MAX_PARSE_LENGTH) {
        const text = plain.trim();
        const json = text.startsWith('{');
        try {
            const object = json ? parseObject(text) : parseLogfmt(text);
            if (object) {
                addFields(record, object);
                for (const [id, names] of Object.entries(ALIASES)) {
                    const name = names.find(candidate => {
                        const value = object[candidate];
                        return (typeof value === 'string' && value.trim()) || (id !== '@message' && typeof value === 'number');
                    });
                    if (!name) continue;
                    const key = pathFor('', name);
                    aliases.set(id, name);
                    fields.set(id, stripAnsiCodes(String(object[name])));
                    fields.delete(key);
                }
                format = json ? 'JSON' : 'logfmt';
            }
        } catch {
            // Truncated records and unknown escape sequences stay readable.
            fields.clear();
            aliases.clear();
            record.composite = undefined;
        }
    } else {
        record.limited = true;
    }
    if (!fields.has('@message')) fields.set('@message', plain);
    fields.set('@format', format);
    if (entry.timestamp) fields.set('@time', entry.timestamp);
    const pod = entry.podName ?? prefix?.podName ?? (sources.allPods ? prefix?.name : sources.pod);
    const container = entry.container ?? prefix?.containerName ?? (sources.allContainers
        ? (sources.allPods ? (pod && sources.podContainerMap?.[pod]?.[0]) : prefix?.name)
        : sources.container);
    if (pod) fields.set('@pod', sources.qualifyPods && entry.namespace ? `${entry.namespace}/${pod}` : pod);
    if (container) fields.set('@container', container);
    return record;
}

/** Do not retain an extra parsed tree per line after a search of a large history. */
export function createLogReader(sources: LogSources): ReadLog {
    const cache = new Map<LogEntry, LogRecord>();
    let chars = 0;
    return entry => {
        const hit = cache.get(entry);
        if (hit) return hit;
        const record = decodeLog(entry, sources);
        if (entry.content.length > MAX_PARSE_LENGTH) return record;
        cache.set(entry, record);
        chars += entry.content.length;
        while (cache.size > MAX_CACHE || chars > MAX_CACHE_CHARS) {
            const oldest = cache.keys().next().value!;
            cache.delete(oldest);
            chars -= oldest.content.length;
        }
        return record;
    };
}

export function matchesText(regex: RegExp, text: string): boolean {
    regex.lastIndex = 0;
    return regex.test(text);
}

/** Raw matching retains existing regex semantics. Test decoded values separately to find
 * escaped text and nested paths, without counting one line twice or searching transport time. */
export function matchesLog(entry: LogEntry, regex: RegExp, read?: ReadLog, literal?: string): boolean {
    const text = entry.content;
    if (matchesText(regex, text.includes('\x1b') ? stripAnsiCodes(text) : text)) return true;
    if (!read) return false;
    // Ordinary literals already occur verbatim unless escapes or synthesized field paths
    // are involved. Keep a miss cheap when scanning tens of thousands of historical lines.
    if (literal && !/[.\[\]]/.test(literal) && !text.includes('\\') && !text.includes('\x1b')) return false;
    const { fields } = read(entry);
    if (fields.get('@format') === 'Text') return false;
    for (const [key, value] of fields) {
        if (key === '@time' || key === '@format' || key === '@pod' || key === '@container') continue;
        if (matchesText(regex, value) || (!key.startsWith('@') && matchesText(regex, key))) return true;
    }
    return false;
}

export interface LogSample {
    size: number;
    counts: Map<string, number>;
    sources: Map<string, string>;
    services: Set<string>;
    structured: number;
    limited: boolean;
}

/** Keep the shortest suffix that still distinguishes e.g. Orders.Handler and Stock.Handler. */
function loggerNames(values: Set<string>) {
    const names = new Map<string, string>();
    const counts = new Map<string, number>();
    for (const name of values) {
        let suffix = '';
        for (const part of name.split('.').reverse()) {
            suffix = suffix ? `${part}.${suffix}` : part;
            counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
        }
    }
    for (const full of values) {
        const parts = full.split('.');
        let suffix = parts.pop()!;
        while (parts.length && counts.get(suffix)! > 1) suffix = `${parts.pop()}.${suffix}`;
        names.set(full, parts.length ? '…' + suffix : full);
    }
    return names;
}

/** Sample on initial display and when opening Fields. Never walk the entire live buffer. */
export function sampleLogs(entries: LogEntry[], count: number, read: ReadLog, limit = SAMPLE_LINES): LogSample {
    const counts = new Map<string, number>();
    const loggers = new Set<string>();
    const services = new Set<string>();
    let structured = 0;
    let limited = false;
    let size = 0;
    let chars = 0;
    for (let i = count - 1; i >= 0 && size < limit && chars < MAX_CACHE_CHARS; i--) {
        const row = read(entries[i]);
        size++;
        chars += entries[i].content.length;
        if (row.fields.get('@format') !== 'Text') structured++;
        for (const [key, value] of row.fields) {
            if (row.composite?.has(key)) continue;
            if (counts.size < MAX_CATALOG || counts.has(key) || key.startsWith('@')) {
                counts.set(key, (counts.get(key) ?? 0) + 1);
            } else limited = true;
            if (key === '@source' && value.length <= MAX_FIELD_NAME) loggers.add(value);
            if (key === 'service') services.add(value);
        }
        if (row.limited) limited = true;
    }
    return { size, counts, sources: loggerNames(loggers), services, structured, limited };
}
