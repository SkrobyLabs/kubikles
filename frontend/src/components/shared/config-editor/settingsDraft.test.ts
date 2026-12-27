import { describe, expect, it } from 'vitest';
import { configSchema } from '~/config/configSchema';
import { aiSchema, aiDefaults } from '~/plugins/ai/config';
import { checkSettings, draftValues, encodeSettings, settingsCompletion } from './settingsDraft';
import { preferences, displaySetting } from './preferences';

const defaults = { ai: aiDefaults };
const schema = { ...configSchema, ai: aiSchema };
const rows = preferences({ ui: { compactRows: true }, kubernetes: { apiTimeoutMs: 75000 }, ai: aiDefaults }, defaults, schema);
const values = draftValues(rows);

describe('live settings projection', () => {
    it('keeps schema comments, strings, typed arrays, dynamic maps and honest overrides', () => {
        expect(rows.filter(item => item.changed).map(item => item.path).sort()).toEqual(['kubernetes.apiTimeoutMs', 'ui.compactRows']);
        const input = { ...values,
            ui: { ...values.ui, sidebar: { layout: [{ id: 'mine', title: 'New', items: ['pods', 'nodes'] }] } },
            ai: { ...values.ai, providerModels: { 'openai-api': 'model-1', 'gen.test': 'other' }, commandAllowlist: ['helm list'] },
            kubernetes: { ...values.kubernetes, extraKubeconfigPaths: ['/tmp/file"name', '/tmp/a=b', '/tmp/file2'] },
        };
        const flat = encodeSettings('flat', input, rows);
        expect(flat).toContain('# ' + configSchema.logs.lineWrap.description);
        for (const mode of ['json', 'flat'] as const) {
            const draft = checkSettings(mode, encodeSettings(mode, input, rows), rows);
            expect(draft.errors).toEqual([]);
            expect(draft.data).toEqual(input);
            expect(draft.changes.map(item => item.path).sort()).toEqual([
                'ai.commandAllowlist', 'ai.providerModels', 'kubernetes.extraKubeconfigPaths', 'ui.sidebar.layout',
            ]);
        }
    });

    it('marks exact lines and columns and never quotes bad values in diagnostics', () => {
        const invalid = checkSettings('json', '{\n  "kubernetes": {\n    "apiTimeoutMs": 10\n  },\n  "logs": {"wrap": "VERY_PRIVATE"}\n}', rows);
        expect(invalid.errors).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: 'kubernetes.apiTimeoutMs', line: 3, column: 21 }),
            expect.objectContaining({ path: 'logs.wrap', line: 5 }),
        ]));
        expect(JSON.stringify(invalid.errors)).not.toContain('VERY_PRIVATE');
        expect(checkSettings('flat', '# test\nlogs.lineWrap = true\nlogs.position = "top"', rows).errors[0]).toMatchObject({ line: 3 });
    });

    it('treats missing values as resets with their actual defaults', () => {
        const check = checkSettings('json', '{}', rows);
        expect(check.changes.map(({ path, next }) => [path, next]).sort()).toEqual([
            ['kubernetes.apiTimeoutMs', 60000], ['ui.compactRows', false],
        ]);
        const properties = settingsCompletion(rows).properties;
        expect(properties.kubernetes.properties.apiTimeoutMs.minimum).toBe(10000);
        expect(properties.ai.properties.apiKey).toBeUndefined();
        expect(properties.logs.properties.lineWrap.description).toEqual(configSchema.logs.lineWrap.description);
        expect(properties.ai.properties.commandAllowlist.default).toEqual([]);
    });

    it('accepts legacy comments and unquoted values', () => {
        const draft = checkSettings('flat', "// hello\nlogs.position = all\nui.zoomLevel = .75\nai.model = 'sonnet'\nai.providerModels.codex-cli = model", rows);
        expect(draft.errors).toEqual([]);
        expect(draft.data).toMatchObject({ logs: { position: 'all' }, ui: { zoomLevel: 0.75 },
            ai: { model: 'sonnet', providerModels: { 'codex-cli': 'model' } } });
    });

    it.each([
        'logs.wrap = true', 'logs.lineWrap = 1', 'logs.lineWrap = true\nlogs.lineWrap = true',
        'logs = true\nlogs.lineWrap = true', 'logs.lineWrap = false\nlogs = {}', 'logs = ', 'logs.lineWrap = f',
        'ui.zoomLevel = -5', 'ui.zoomLevel = 1e400', 'ai.allowedTools = [""]', 'ai.allowedTools = ["bad",]',
        'ai.apiKey = secret', 'kubernetes.extraKubeconfigPaths = [4]', 'kubernetes.extraKubeconfigPaths = [""]',
        'ai.bedrock.region = false', 'logs..search = true', '__proto__.bad = true', 'constructor.prototype.bad = true',
    ])('rejects invalid Flat input %s', value => {
        expect(checkSettings('flat', value, rows).errors.length).toBeGreaterThan(0);
    });

    it.each([
        'null', '[]', '{"logs":{"lineWrap":true,"lineWrap":false}}', '{"logs":{"lineWrap":true},}',
        '{"ui":{"sidebar":{"layout":[{"items":1}]}}}', '{"ai":{"providerModels":{"constructor":"key"}}}',
        '{"ai":{"__proto__":{"bad":true}}}', '{"logs.lineWrap":true}', '{"logs":{"lineWrap":false}', '{"logs":null}',
    ])('rejects invalid JSON input %s', value => {
        expect(checkSettings('json', value, rows).errors.length).toBeGreaterThan(0);
    });

    it('masks credentials in comparisons', () => {
        for (const value of ['Bearer do-not-show', 'https://me:do-not-show@host', { token: 'do-not-show' }]) {
            expect(displaySetting('app.value', value)).not.toContain('do-not-show');
        }
        expect(displaySetting('ai.apiKey', 'do-not-show')).toBe('[masked]');
    });
});

it('round trips dotted context names without splitting them into group paths', () => {
    const input = { kubernetes: { contextOverrides: { 'work.east': { apiTimeoutMs: 20000 } } } };
    const draft = checkSettings('flat', encodeSettings('flat', input, rows), rows);
    expect(draft.errors).toEqual([]);
    expect(draft.data).toEqual(input);
    expect(checkSettings('flat', 'kubernetes.contextOverrides = {"work.east":{"apiTimeoutMs":1}}', rows).errors).toHaveLength(1);
});
