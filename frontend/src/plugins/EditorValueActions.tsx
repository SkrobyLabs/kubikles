import { PluginBoundary } from './PluginBoundary';
import { memo } from 'react';
import { usePlugins } from './PluginHost';

interface DataEntry {
    value?: string;
    encoding?: string;
    isBinary?: boolean;
    source?: string;
}

// Keep binary data, the full Secret and unrelated text out of action props.
// These selectors are trusted code shipped with the app.
export const EditorValueActions = memo(function EditorValueActions({ entry }: { entry: DataEntry }) {
    const { active } = usePlugins();
    if (!entry.value || entry.isBinary || entry.encoding === 'base64' || entry.source === 'binaryData') return null;

    if (!active.some(p => p.editorValue)) return null;
    const matches = entry.value.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g);
    if (!matches) return null;
    return active.map(({ id, name, editorValue }) => {
        if (editorValue?.input !== 'pem-certificates') return null;
        const { Action } = editorValue;
        return <PluginBoundary key={id} name={name}><Action text={matches.join('\n')} /></PluginBoundary>;
    });
});
