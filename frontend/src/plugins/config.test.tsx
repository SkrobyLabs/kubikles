import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { searchFields, getModifiedFields } from '~/config/configSchema';
import { splitPluginConfig, useSettingsSchema } from './config';
import { aiDefaults, aiSchema } from './ai/config';
import { PluginHost } from './PluginHost';

const saved = { ai: { vertex: { project: 'kept-project' }, model: 'custom-model' }, logs: { lineWrap: false } };
const assistant = {
    id: 'ai', name: 'AI Assistant',
    settings: { defaults: aiDefaults, schema: aiSchema, Section: () => null },
};

it('preserves inactive settings apart from editor changes and resets', () => {
    const { visible, hidden } = splitPluginConfig(saved, []);
    expect(visible).toEqual({ logs: saved.logs });
    expect(hidden).toEqual({ ai: saved.ai });
    const edited = splitPluginConfig({ ai: { model: 'overwrite' }, logs: { lineWrap: true } }, []);
    const next = splitPluginConfig({ ...edited.visible, ...hidden }, [assistant]);
    expect(next).toEqual({ visible: { ai: saved.ai, logs: { lineWrap: true } }, hidden: {} });
    expect(splitPluginConfig({ ...hidden }, [assistant]).visible.ai).toBe(saved.ai);
});

it('only includes active sections in search and reset previews', () => {
    function Fields() {
        const schema = useSettingsSchema();
        return <span>
            {searchFields('Bedrock', schema)?.ai && 'bedrock'}
            {getModifiedFields(saved, schema).map(field => field.path).join(',')}
        </span>;
    }
    const render = (active: typeof assistant[]) => renderToStaticMarkup(
        <PluginHost runtime={{ active, statuses: [], errors: [] }}><Fields /></PluginHost>,
    );
    expect(render([])).not.toContain('bedrock');
    expect(render([])).not.toContain('ai.');
    expect(render([assistant])).toContain('bedrock');
    expect(render([assistant])).toContain('ai.model');
});
