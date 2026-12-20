import { describe, expect, it } from 'vitest';
import { buildPickerSections, chatModelLabel, chatProviderId, modelName, qualifiedChatModel } from './aiChatModel';

const provider = (id: string, vendor: string, accessMode: string, available: boolean, name = id) =>
    ({ id, name, vendor, accessMode, available, status: available ? 'ok' : `${id} is not configured` });

// Registration order, not display order
const providers = [
    provider('anthropic-api', 'claude', 'api', true, 'Anthropic API'),
    provider('openai-api', 'openai', 'api', false),
    provider('deepseek-api', 'deepseek', 'api', false),
    provider('claude-cli', 'claude', 'cli', true, 'Claude CLI'),
    provider('codex-cli', 'openai', 'cli', true),
    provider('gemini-api', 'gemini', 'api', false),
];

const models = [
    { value: 'codex-cli/gpt-5.2-codex', label: 'GPT-5.2 Codex', provider: 'codex-cli' },
    { value: 'anthropic-api/opus', label: 'Opus 4.8', provider: 'anthropic-api' },
    { value: 'anthropic-api/sonnet', label: 'Sonnet 4.8', provider: 'anthropic-api' },
    { value: 'openai-api/gpt-5.2', label: 'GPT-5.2', provider: 'openai-api' },
    { value: 'claude-cli/sonnet', label: 'Sonnet', provider: 'claude-cli' },
];

describe('buildPickerSections', () => {
    it('groups configured providers by vendor with their models', () => {
        const { configured } = buildPickerSections(providers, models);
        expect(configured.map(g => g.vendor)).toEqual(['claude', 'openai']);
        expect(configured[0].providers.map(p => p.provider.id)).toEqual(['anthropic-api', 'claude-cli']);
        expect(configured[0].providers[0].models.map(m => m.value)).toEqual(['anthropic-api/opus', 'anthropic-api/sonnet']);
        expect(configured[1].providers[0].models.map(m => m.value)).toEqual(['codex-cli/gpt-5.2-codex']);
    });

    it('lists unavailable providers under not configured in vendor order', () => {
        const { notConfigured } = buildPickerSections(providers, models);
        expect(notConfigured.map(p => p.id)).toEqual(['openai-api', 'gemini-api', 'deepseek-api']);
    });
});

describe('chatProviderId', () => {
    it('reads the provider prefix of a compound model', () => {
        expect(chatProviderId('codex-cli/o3', providers, 'Anthropic API')).toBe('codex-cli');
    });

    it('uses the active backend provider for a bare model name', () => {
        expect(chatProviderId('sonnet', providers, 'Claude CLI')).toBe('claude-cli');
    });

    it('falls back to anthropic-api for a bare model name with no known active provider', () => {
        expect(chatProviderId('sonnet', providers, '')).toBe('anthropic-api');
        expect(chatProviderId('sonnet', [], 'Claude CLI')).toBe('anthropic-api');
    });
});

describe('model names', () => {
    it('strips and adds the provider prefix', () => {
        expect(modelName('anthropic-api/opus')).toBe('opus');
        expect(modelName('sonnet')).toBe('sonnet');
        expect(qualifiedChatModel('sonnet', 'claude-cli')).toBe('claude-cli/sonnet');
        expect(qualifiedChatModel('codex-cli/o3', 'claude-cli')).toBe('codex-cli/o3');
    });
});

describe('chatModelLabel', () => {
    it('shows vendor, access mode and model label', () => {
        expect(chatModelLabel('anthropic-api/opus', 'anthropic-api', providers, models)).toBe('Claude · API key / Opus 4.8');
        expect(chatModelLabel('codex-cli/gpt-5.2-codex', 'codex-cli', providers, models)).toBe('OpenAI · CLI / GPT-5.2 Codex');
    });

    it('resolves a bare model name against its provider', () => {
        expect(chatModelLabel('sonnet', 'claude-cli', providers, models)).toBe('Claude · CLI / Sonnet');
    });

    it('falls back to the raw names before the lists load', () => {
        expect(chatModelLabel('codex-cli/o3', 'codex-cli', [], [])).toBe('codex-cli / o3');
    });
});
