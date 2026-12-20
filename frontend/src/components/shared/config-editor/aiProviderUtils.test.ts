import { describe, expect, it } from 'vitest';
import {
    groupProvidersByVendor,
    providerDefaultModel,
    providerOfModel,
    sortProviders,
} from './aiProviderUtils';

// Registry keys as returned by GetAIProviders (registration order, not display order).
const providers = [
    { id: 'anthropic-api', vendor: 'claude', accessMode: 'api' },
    { id: 'anthropic-vertex', vendor: 'claude', accessMode: 'vertex' },
    { id: 'anthropic-bedrock', vendor: 'claude', accessMode: 'bedrock' },
    { id: 'openai-api', vendor: 'openai', accessMode: 'api' },
    { id: 'gemini-api', vendor: 'gemini', accessMode: 'api' },
    { id: 'gemini-vertex', vendor: 'gemini', accessMode: 'vertex' },
    { id: 'deepseek-api', vendor: 'deepseek', accessMode: 'api' },
    { id: 'claude-cli', vendor: 'claude', accessMode: 'cli' },
    { id: 'codex-cli', vendor: 'openai', accessMode: 'cli' },
    { id: 'gemini-cli', vendor: 'gemini', accessMode: 'cli' },
];

describe('sortProviders / groupProvidersByVendor', () => {
    it('orders vendors Claude, OpenAI, Gemini, DeepSeek and access modes api, cli, vertex, bedrock', () => {
        expect(sortProviders(providers).map(p => p.id)).toEqual([
            'anthropic-api', 'claude-cli', 'anthropic-vertex', 'anthropic-bedrock',
            'openai-api', 'codex-cli',
            'gemini-api', 'gemini-cli', 'gemini-vertex',
            'deepseek-api',
        ]);
    });

    it('groups every provider under its vendor', () => {
        const groups = groupProvidersByVendor(providers);
        expect(groups.map(g => g.vendor)).toEqual(['claude', 'openai', 'gemini', 'deepseek']);
        expect(groups.flatMap(g => g.providers)).toHaveLength(providers.length);
    });

    it('puts unknown vendors last', () => {
        const ids = sortProviders([{ id: 'x-api', vendor: 'other', accessMode: 'api' }, ...providers]).map(p => p.id);
        expect(ids[ids.length - 1]).toBe('x-api');
    });
});

describe('providerOfModel', () => {
    it('reads the provider prefix of compound ai.model values', () => {
        expect(providerOfModel('anthropic-api/sonnet')).toBe('anthropic-api');
        expect(providerOfModel('codex-cli/o3')).toBe('codex-cli');
        expect(providerOfModel('anthropic-bedrock/us.anthropic.claude-sonnet-4/v1')).toBe('anthropic-bedrock');
    });

    it('falls back to anthropic-api for bare or empty values', () => {
        expect(providerOfModel('sonnet')).toBe('anthropic-api');
        expect(providerOfModel('')).toBe('anthropic-api');
        expect(providerOfModel(undefined)).toBe('anthropic-api');
    });
});

describe('providerDefaultModel', () => {
    const models = [
        { value: 'openai-api/gpt-5', provider: 'openai-api' },
        { value: 'openai-api/gpt-5-mini', provider: 'openai-api' },
        { value: 'gemini-api/gemini-2.5-pro', provider: 'gemini-api' },
    ];

    it('uses the stored ai.providerModels value', () => {
        expect(providerDefaultModel('openai-api', { 'openai-api': 'gpt-5-mini' }, models)).toBe('gpt-5-mini');
    });

    it('falls back to the first suggested model of the provider', () => {
        expect(providerDefaultModel('openai-api', {}, models)).toBe('gpt-5');
        expect(providerDefaultModel('gemini-api', undefined, models)).toBe('gemini-2.5-pro');
    });

    it('returns an empty string when the provider has no models', () => {
        expect(providerDefaultModel('codex-cli', {}, models)).toBe('');
    });
});
