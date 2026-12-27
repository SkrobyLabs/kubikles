import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('~/lib/wailsjs-adapter/go/app/App', () => ({
    GetAIProviders: vi.fn(() => Promise.resolve([])),
    GetAIModels: vi.fn(() => Promise.resolve([])),
    SetVertexConfig: vi.fn(() => Promise.resolve()),
    SetAIBedrockConfig: vi.fn(() => Promise.resolve()),
    GetAPIKeyStatus: vi.fn(() => Promise.resolve('not_set')),
    SetAPIKey: vi.fn(() => Promise.resolve()),
    ClearAPIKey: vi.fn(() => Promise.resolve()),
}));
vi.mock('wailsjs/go/app/App', () => ({
    GetCrashLogPath: vi.fn(() => Promise.resolve('')),
    OpenCrashLogDir: vi.fn(() => Promise.resolve()),
    GetIssueRulesDir: vi.fn(() => Promise.resolve('')),
    OpenIssueRulesDir: vi.fn(() => Promise.resolve()),
}));
vi.mock('~/context', () => ({
    useTheme: () => ({ themes: [], uiFonts: [], monoFonts: [] }),
}));

// ConfigSection reads the zoom level from localStorage; the node test environment has none.
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });

import AIProviderSettings from './AIProviderSettings';
import AISettings from '~/plugins/ai/Settings';
import { aiSchema } from '~/plugins/ai/config';
import { searchFields } from '~/config/configSchema';

const { _meta, ...aiFields } = aiSchema;

const render = (props: Partial<React.ComponentProps<typeof AIProviderSettings>> = {}) =>
    renderToStaticMarkup(
        <AIProviderSettings
            schema={aiFields.provider}
            sectionSchema={aiFields}
            config={{ ai: { model: 'anthropic-api/sonnet' } }}
            onFieldChange={() => {}}
            {...props}
        />,
    );

describe('AIProviderSettings', () => {
    it.each([
        ['codex-cli', 'model_reasoning_effort'],
        ['claude-cli', '--effort'],
        ['gemini-cli', '--approval-mode'],
    ])('shows the CLI option for %s only', (targetProvider, flag) => {
        const html = render({ targetProvider });
        expect(html).toContain(flag);
        for (const other of ['model_reasoning_effort', '--effort', '--approval-mode']) {
            if (other !== flag) expect(html).not.toContain(other);
        }
        expect(render({ targetProvider: 'openai-api' })).not.toContain(flag);
    });

    it('selects the provider of ai.model initially', () => {
        const html = render({ config: { ai: { model: 'codex-cli/o3' } } });
        expect(html).not.toContain('API Key');
        expect(html).not.toContain('Google Vertex AI');
        expect(html).not.toContain('Amazon Bedrock');
    });

    it('shows only the API key field for openai-api', () => {
        const html = render({ targetProvider: 'openai-api' });
        expect(html).toContain('OpenAI API Key');
        expect(html).not.toContain('Anthropic API Key');
        expect(html).not.toContain('Google Vertex AI');
        expect(html).not.toContain('Amazon Bedrock');
    });

    it('shows region and profile, and no API key, for anthropic-bedrock', () => {
        const html = render({ targetProvider: 'anthropic-bedrock' });
        expect(html).toContain('Amazon Bedrock');
        expect(html).toContain('Region');
        expect(html).toContain('Profile');
        expect(html).not.toContain('API Key');
    });

    it('shows the Vertex AI group for both Vertex providers', () => {
        for (const id of ['anthropic-vertex', 'gemini-vertex']) {
            const html = render({ targetProvider: id });
            expect(html).toContain('Google Cloud Project');
            expect(html).not.toContain('API Key');
            expect(html).not.toContain('Amazon Bedrock');
        }
    });

    it('shows no credential fields for a CLI provider', () => {
        const html = render({ targetProvider: 'claude-cli' });
        expect(html).not.toContain('API Key');
        expect(html).not.toContain('Region');
        expect(html).toContain('Default model for this provider');
        expect(html).toContain('Use as default for new chats');
    });
});

describe('ConfigSection ai', () => {
    it('renders one provider panel and no other provider fields', () => {
        const html = renderToStaticMarkup(
            <AISettings config={{ ai: { model: 'openai-api/gpt-5' } }} onFieldChange={() => {}} searchResults={null} />,
        );
        expect(html.match(/data-testid="ai-provider-panel"/g)).toHaveLength(1);
        expect(html).toContain('Default model for new chats');
        expect(html).toContain('OpenAI API Key');
        expect(html).not.toContain('Anthropic API Key');
        expect(html).not.toContain('Gemini API Key');
        expect(html).not.toContain('Amazon Bedrock');
        expect(html).toContain('Request Timeout');
    });

    it('shows the provider panel with the Bedrock fields when searching for "Bedrock"', () => {
        const results = searchFields('Bedrock', { ai: aiSchema });
        expect(results).toHaveProperty('ai');
        const html = renderToStaticMarkup(
            <AISettings config={{ ai: { model: 'anthropic-api/sonnet' } }} onFieldChange={() => {}} searchResults={results} />,
        );
        expect(html).toContain('data-testid="ai-provider-panel"');
        expect(html).toContain('Profile');
        expect(html).not.toContain('Request Timeout');
    });

    it('finds the API key fields when searching for "API key"', () => {
        expect(searchFields('API key', { ai: aiSchema })?.ai).toEqual(
            expect.arrayContaining(['apiKey', 'openaiApiKey', 'geminiApiKey', 'deepseekApiKey']),
        );
    });
});
