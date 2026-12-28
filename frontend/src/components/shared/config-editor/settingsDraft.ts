import { parseTree, printParseErrorCode, type Node, type ParseError } from 'jsonc-parser';
import { validateConfig } from '~/lib/validation/schemas/config';
import { equalSetting, readSetting, type Preference, type Settings } from './preferences';

export type TextMode = 'flat' | 'json';
export type Location = { line: number; column: number; length: number };
type Problem = Location & { message: string; path: string };
export type DraftCheck = {
    data: Settings;
    locations: Map<string, Location>;
    errors: Problem[];
    changes: (Preference & { next: unknown })[];
};
const invalidKey = (key: string) => !key || ['__proto__', 'prototype', 'constructor'].includes(key);
const own = (obj: Settings, key: string) => Object.prototype.hasOwnProperty.call(obj, key);
const keyPattern = /^[A-Za-z0-9_-]+$/;
const root: Location = { line: 1, column: 1, length: 1 };

export function draftValues(rows: Preference[]): Settings {
    const result: Settings = {};
    for (const { path, value } of rows) {
        if (value === undefined) continue;
        const parts = path.split('.');
        if (parts.some(invalidKey)) continue;
        const key = parts.pop()!;
        const target = parts.reduce((obj, field) => obj[field] ??= {}, result);
        target[key] = value;
    }
    return result;
}

export function encodeSettings(mode: TextMode, values: Settings, rows: Preference[]) {
    if (mode === 'json') return JSON.stringify(values, null, 2);
    const lines: string[] = [];
    const comments = new Map(rows.map(row => [row.path, row.field.description]));
    function write(path: string, value: unknown) {
        if (value === undefined) return;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            const entries = Object.entries(value);
            if (entries.length && entries.every(([key]) => keyPattern.test(key))) {
                for (const [key, child] of entries) write(path ? path + '.' + key : key, child);
                return;
            }
        }
        const description = comments.get(path);
        if (description) lines.push('# ' + description.replace(/\s*\n\s*/g, ' '));
        if (path) lines.push(path + ' = ' + JSON.stringify(value));
    }
    write('', values);
    return lines.join('\n');
}

// Use the same path inventory for validation, comparison and Monaco. Inactive
// plugins are intentionally outside this projection and preserved by ConfigContext.
export function checkSettings(mode: TextMode, text: string, rows: Preference[]): DraftCheck {
    let data: Settings = {};
    const errors: Problem[] = [];
    const locations = new Map<string, Location>();
    const fields = new Map(rows.map(row => [row.path, row]));
    const start = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') start.push(i + 1);
    function locate(offset: number, length: number): Location {
        let i = 0, hi = start.length;
        while (i + 1 < hi) {
            const mid = (i + hi) >> 1;
            if (start[mid] <= offset) i = mid;
            else hi = mid;
        }
        return { line: i + 1, column: offset - start[i] + 1, length: Math.max(1, length) };
    }
    function error(path: string, message: string, where = locations.get(path) ?? root) {
        errors.push({ ...where, path, message });
    }
    function parse(raw: string, path: string, offset: number) {
        const issues: ParseError[] = [];
        const tree = parseTree(raw, issues, { disallowComments: true, allowTrailingComma: false });
        for (const issue of issues) {
            const label = printParseErrorCode(issue.error).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
            error(path, label.charAt(0).toUpperCase() + label.slice(1), locate(offset + issue.offset, issue.length));
        }
        if (!tree || issues.length) return undefined;
        function visit(node: Node, key: string) {
            if (key) locations.set(key, locate(offset + node.offset, node.length));
            if (node.type === 'array') node.children?.forEach((item, i) => visit(item, key + '.' + i));
            if (node.type !== 'object') return;
            const seen = new Set<string>();
            for (const property of node.children ?? []) {
                const [name, value] = property.children!;
                const next = key ? key + '.' + name.value : name.value;
                const where = locate(offset + name.offset, name.length);
                if (invalidKey(name.value)) error(key, 'Invalid property name', where);
                else if (seen.has(name.value)) error(next, 'Duplicate setting', where);
                seen.add(name.value);
                visit(value, next);
            }
        }
        visit(tree, path);
        try { return JSON.parse(raw); }
        catch { error(path, 'Expected valid JSON', locate(offset, 1)); }
    }

    if (mode === 'json') {
        const parsed = parse(text, '', 0);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
        else if (!errors.length) error('', 'Expected an object of settings');
    } else {
        const assigned = new Set<string>();
        text.split('\n').forEach((line, index) => {
            if (/^\s*(?:#|\/\/|$)/.test(line)) return;
            const where = { line: index + 1, column: 1, length: line.length || 1 };
            const pair = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.+?)\s*$/);
            if (!pair || !pair[2].trim()) return error('', 'Expected section.setting = value', where);
            const [, path, raw] = pair;
            const parts = path.split('.');
            if (parts.some(invalidKey)) return error('', 'Invalid setting name', where);
            const last = parts.pop()!;
            let target = data, prefix = '';
            for (const part of parts) {
                prefix = prefix ? prefix + '.' + part : part;
                if (assigned.has(prefix)) return error(path, 'Conflicting setting', where);
                if (!own(target, part)) target[part] = {};
                target = target[part];
                if (!locations.has(prefix)) locations.set(prefix, where);
            }
            if (own(target, last)) return error(path, 'Duplicate or conflicting setting', where);
            assigned.add(path);
            locations.set(path, where);
            const offset = start[index] + line.indexOf(raw, line.indexOf('=') + 1);
            if (raw.startsWith("'")) {
                if (raw.length < 2 || !raw.endsWith("'")) return error(path, 'Unterminated string', where);
                target[last] = raw.slice(1, -1);
            } else if (/^(?:[\[{"\]]|true$|false$|null$|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$)/.test(raw)) {
                target[last] = parse(raw, path, offset);
            } else if (/^-?\.\d+$/.test(raw)) target[last] = Number(raw);
            else target[last] = raw;
        });
    }

    if (!errors.length) {
        const paths = [...fields.keys()];
        function validateFields(obj: Settings, prefix = '') {
            for (const [key, value] of Object.entries(obj)) {
                const path = prefix + key;
                const row = fields.get(path);
                if (!keyPattern.test(key) || (!row && !paths.some(other => other.startsWith(path + '.')))) {
                    error(path, 'Unknown or unavailable setting');
                } else if (!row) {
                    if (value && typeof value === 'object' && !Array.isArray(value)) validateFields(value, path + '.');
                    else error(path, 'Expected a group of settings');
                } else if (row.field.type === 'enum' && row.field.options?.length &&
                    !row.field.options.some((item: { value: string }) => item.value === value)) {
                    error(path, 'Choose one of the listed options');
                } else if (row.field.type === 'checkboxGroup' && Array.isArray(value) &&
                    value.some(entry => typeof entry !== 'string' || !entry.trim())) {
                    error(path, 'Enter non-empty names');
                }
            }
        }
        validateFields(data);
        for (const issue of validateConfig(data).issues) {
            const path = issue.path.join('.');
            if (!errors.some(issue => issue.path === path)) error(path, issue.message);
        }
    }
    const changes: DraftCheck['changes'] = [];
    if (!errors.length) {
        for (const row of rows) {
            const value = readSetting(data, row.path);
            const next = value === undefined ? row.initial : value;
            if (!equalSetting(row.value, next, row.path)) changes.push({ ...row, next });
        }
    }
    return { data, locations, errors, changes };
}

export function settingsCompletion(rows: Preference[]) {
    const object = (): Settings => ({ type: 'object', properties: {}, additionalProperties: false });
    const schema = object();
    for (const { path, field, initial } of rows) {
        const parts = path.split('.');
        if (parts.some(invalidKey)) continue;
        const key = parts.pop()!;
        const parent = parts.reduce((target, name) => target.properties[name] ??= object(), schema);
        const isArray = Array.isArray(initial) || path === 'ui.sidebar.excludedItems' || field.type === 'sidebarLayout';
        parent.properties[key] = {
            description: field.description ?? field.label, default: initial,
            type: isArray ? 'array' : field.type === 'number' && field.step >= 1 ? 'integer'
                : initial === undefined ? undefined : typeof initial,
            items: isArray ? { type: field.type === 'sidebarLayout' ? 'object' : 'string' } : undefined,
            enum: field.type === 'enum' ? field.options?.map((option: Settings) => option.value) : undefined,
            minimum: field.min, maximum: field.max,
        };
    }
    return schema;
}
