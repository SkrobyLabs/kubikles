import { diagnosticText } from '~/utils/diagnosticText';
import type { Observation } from './Evidence';

export interface AIRequestPreview {
    session: string;
    model: string;
    context: string;
    namespaces: string[];
    text: string;
    message: string;
    view: string;
    system: string;
    tools: string[];
    commands: string[];
    timeout: number;
    option: string;
    turns: number;
}
export type Excerpt = Pick<Observation,'context'|'kind'|'namespace'|'name'|'uid'|'source'|'container'|'at'> & { lines: string[] };

// Best effort. Still give the operator the entire outgoing text to check.
export function maskPrompt(value: string) {
    const filtered = diagnosticText(value)
        .replace(/^([ \t]*(?:-[ \t]*)?(?:token|password|client[_-]?secret|authorization|private[_-]?key|api[_-]?key|secret[_-]?access[_-]?key)[ \t]*[:=]).*$/gim, '$1 [masked]')
        .replace(/^(\s*-\s*name:\s*[\w.-]*(?:TOKEN|PASSWORD|SECRET|API_KEY)[\w.-]*\s*\n\s*value:\s*).*$/gim, '$1[masked]');
    if (!/^\s*kind:\s*Secret\s*$/im.test(value)) return filtered;
    return filtered.replace(/^(stringData|data):[^\n]*(?:\n[ \t]+[^\n]*)*/gm,'$1: [masked]');
}

export function excerptFrom(item: Observation): Excerpt {
    const { text, ...metadata } = item;
    return { ...metadata, lines: maskPrompt(text.slice(0,8192)).split(/\r?\n/).slice(0,100) };
}

export function excerptName(row: Excerpt) {
    return [row.source, [row.kind,row.namespace,row.name,row.container].filter(Boolean).join('/'),
        new Date(row.at).toISOString()].join(' · ');
}

export function questionWithEvidence(question: string, rows: Excerpt[]) {
    const selected = rows.filter(e => e.lines.some(line => line.trim()));
    return [maskPrompt(question).trim(), ...selected.map((item,i) =>
        '[E' + (i + 1) + '] ' + maskPrompt(excerptName(item)) + '\n' + item.lines.join('\n'))].join('\n\n');
}

export function sameRequest(a: AIRequestPreview, b: AIRequestPreview) {
    // Include the model, tool grants and session. A new destination needs a new review.
    return JSON.stringify(a) === JSON.stringify(b);
}
