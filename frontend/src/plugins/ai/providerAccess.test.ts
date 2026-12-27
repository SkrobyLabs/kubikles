import { expect, it } from 'vitest';
import { toolsForProvider } from './providerAccess';

it('honors both forms of a Kubikles tool name without widening desktop access or crossing providers', () => {
    const grants = ['get_events', 'mcp__kubikles__get_events', 'mcp__external__read', 'run_command'];
    const blocks = { 'openai-api': ['get_events', 'mcp__kubikles__run_command'] };
    expect(toolsForProvider(grants, blocks, 'openai-api')).toEqual(['mcp__external__read']);
    expect(toolsForProvider(grants, blocks, 'codex-cli')).toEqual(grants);
    expect(toolsForProvider([], blocks, 'openai-api')).toEqual([]);
});
