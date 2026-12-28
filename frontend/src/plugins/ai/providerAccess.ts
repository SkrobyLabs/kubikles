export type ProviderBlocks = Record<string, string[]>;
export function restrictedTools(blocks: ProviderBlocks | undefined, id: string) {
    return blocks && Object.prototype.hasOwnProperty.call(blocks, id) ? blocks[id] : [];
}

// A provider can narrow desktop grants. It cannot enable additional tools.
// Normalize both spellings so a qualified MCP name obeys the same choice.
const normalize = (tool: string) => tool.replace(/^mcp__kubikles__/, '');
export function toolsForProvider(allowed: string[], blocks: ProviderBlocks | undefined, id: string) {
    const removed = new Set(restrictedTools(blocks, id).map(normalize));
    return allowed.filter(name => !removed.has(normalize(name)));
}

export function providerTools(get: (path: string) => any, id: string): string[] {
    return toolsForProvider(get('ai.allowedTools') ?? [], get('ai.providerBlockedTools'), id);
}
