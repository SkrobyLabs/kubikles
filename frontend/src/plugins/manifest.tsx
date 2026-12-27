import { lazy } from 'react';
import { z } from 'zod';
import type { PluginDefinition, PluginStatus } from './runtime';

// Only data crosses this boundary. The trusted catalog chooses the contribution
// kind, the host chooses the code and the runtime verifies the registered ID.
export const languageLabels = {
    plaintext: 'Plain Text', json: 'JSON', yaml: 'YAML', xml: 'XML', sql: 'SQL',
    shell: 'Shell', markdown: 'Markdown', javascript: 'JavaScript', go: 'Go',
};
const languages = Object.keys(languageLabels) as (keyof typeof languageLabels)[];
const distinct = (values: string[]) => new Set(values).size === values.length;
const textEditor = z.strictObject({
    kind: z.literal('text-editor'),
    languages: z.array(z.enum(languages)).min(1).max(languages.length).refine(distinct),
    permissions: z.array(z.enum(['storage.draft', 'clipboard.write'])).max(2).refine(distinct),
});
export type TextEditorSpec = z.infer<typeof textEditor>;

const manifest = z.strictObject({
    id: z.string().max(64).regex(/^[a-z][a-z0-9-]*$/),
    name: z.string().max(96).optional(),
    description: z.string().max(512).optional(),
    api: z.strictObject({ min: z.int().positive(), max: z.int().positive() }),
    contribution: z.discriminatedUnion('kind', [
        textEditor,
        z.strictObject({
            kind: z.literal('editor-action'),
            input: z.literal('pem-certificates'),
            display: z.literal('certificate-details'),
        }),
    ]),
});

type Kind = z.infer<typeof manifest>['contribution']['kind'];

export function manifestPlugin(kind: Kind, input: unknown): PluginDefinition | null {
    const parsed = manifest.safeParse(input);
    if (!parsed.success || parsed.data.contribution.kind !== kind) return null;
    const { id, api, contribution } = parsed.data;
    if (contribution.kind === 'editor-action') {
        return {
            id, api,
            load: async () => {
                const { default: Action } = await import('./cert-viewer');
                return { default: { editorValue: { input: contribution.input, Action } } };
            },
        };
    }
    return editorDefinition(id, api, contribution);
}

function editorDefinition(id: string, api: PluginDefinition['api'], spec: TextEditorSpec): PluginDefinition {
    return {
        id, api,
        load: async () => {
            const TextEditor = lazy(() => import('./TextEditor'));
            const Page = () => <TextEditor id={id} spec={spec} />;
            return { default: { pages: { [id]: Page } } };
        },
    };
}

// The desktop has already negotiated the file's API. Independently validate
// the wire version and renderer inputs before creating any UI contribution.
export function localDefinition(status: PluginStatus): PluginDefinition | null {
    const { id, local, live, permissions } = status;
    if (!live || !local || typeof local.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/.test(local.id) ||
        id !== 'local:' + local.id.toLowerCase() || typeof local.revision !== 'string' || !local.revision) return null;
    const api = { min: 1, max: 1 };
    if (local.kind === 'issue-rule' || local.kind === 'wasm-tool') {
        const permission = local.kind === 'issue-rule' ? 'workload.labels' : 'wasm.execute';
        if (!permissions || Object.keys(permissions).length !== 1 ||
            typeof permissions[permission] !== 'boolean' || (status.active && !permissions[permission])) return null;
        if (local.kind === 'issue-rule') return { id, api, load: async () => ({ default: {} }) };
        // No file or module bytes enter the page. Each call carries the exact
        // revision loaded by the host so a stale view can't invoke a replacement.
        const Tool = lazy(() => import('./WasmTool'));
        const Page = () => <Tool id={id} revision={local.revision} />;
        return { id, api, load: async () => ({ default: { pages: { [id]: Page } } }) };
    }
    const spec = textEditor.safeParse({
        kind: local.kind, languages: local.languages, permissions: Object.keys(permissions ?? {}),
    });
    return spec.success ? editorDefinition(id, api, spec.data) : null;
}
