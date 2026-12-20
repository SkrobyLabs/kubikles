import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AIModelPicker from './AIModelPicker';

const providers = [
    { id: 'anthropic-api', name: 'Anthropic API', vendor: 'claude', accessMode: 'api', available: true, status: 'ok' },
    { id: 'openai-api', name: 'OpenAI API', vendor: 'openai', accessMode: 'api', available: false, status: 'not set' },
];
const models = [{ value: 'anthropic-api/opus', label: 'Opus 4.8', provider: 'anthropic-api' }];

const render = (props: Partial<React.ComponentProps<typeof AIModelPicker>> = {}) =>
    renderToStaticMarkup(
        <AIModelPicker
            model="anthropic-api/opus"
            providerId="anthropic-api"
            providers={providers}
            models={models}
            onSelectModel={() => {}}
            onSetUpProvider={() => {}}
            {...props}
        />,
    );

describe('AIModelPicker', () => {
    it('shows the provider and model of the chat, closed by default', () => {
        const html = render();
        expect(html).toContain('Claude · API key / Opus 4.8');
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toContain('Not configured');
    });

    it('is disabled while a response streams', () => {
        expect(render({ disabled: true })).toMatch(/<button[^>]*disabled=""/);
        expect(render()).not.toMatch(/<button[^>]*disabled=""/);
    });
});
