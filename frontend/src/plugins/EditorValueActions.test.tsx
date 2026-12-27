import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { EditorValueActions } from './EditorValueActions';
import { PluginHost } from './PluginHost';

vi.mock('~/context', () => ({ useNotification: () => ({ addNotification: vi.fn() }) }));

const cert = '-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----';
const key = '-----BEGIN PRIVATE KEY-----\nZXhhbXBsZQ==\n-----END PRIVATE KEY-----';
const inspect = vi.fn(({ text }: { text: string }) => <span>{text}</span>);
const plugin = { id: 'cert-viewer', name: 'Viewer', editorValue: { input: 'pem-certificates' as const, Action: inspect } };

function render(entry: React.ComponentProps<typeof EditorValueActions>['entry'], active = [plugin]) {
    return renderToStaticMarkup(
        <PluginHost runtime={{ statuses: [], active, errors: [] }}><EditorValueActions entry={entry} /></PluginHost>,
    );
}

it('limits the viewer to complete PEM certificates, including chains and CRLF', () => {
    const second = cert.replace(/\n/g, '\r\n');
    expect(render({ value: [key, cert, 'unrelated data', second, key].join('\n') }))
        .toBe('<span>' + cert + '\n' + second + '</span>');
});

it('skips disabled plugins, other values and binary data', () => {
    inspect.mockClear();
    expect(render({ value: cert }, [])).toBe('');
    for (const entry of [
        { value: 'plain' }, { value: key }, { value: cert.slice(0, -12) },
        { value: cert, isBinary: true }, { value: cert, encoding: 'base64' }, { value: cert, source: 'binaryData' },
    ]) expect(render(entry)).toBe('');
    expect(inspect).not.toHaveBeenCalled();
});
