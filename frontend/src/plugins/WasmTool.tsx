import { useState } from 'react';
import { CommandLineIcon, PlayIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { RunLocalPlugin } from 'wailsjs/go/app/App';
import { usePlugins } from './PluginHost';

const maxBytes = 16 * 1024;

export default function WasmTool({ id, revision }: { id: string; revision: string }) {
    const plugin = usePlugins().statuses.find(p => p.id === id && p.local?.revision === revision);
    const [input, setInput] = useState('');
    const [output, setOutput] = useState<string | null>(null);
    const [error, setError] = useState('');
    const [running, setRunning] = useState(false);
    const bytes = new TextEncoder().encode(input).length;
    const tooLong = bytes > maxBytes;
    if (!plugin?.active || !plugin.permissions?.['wasm.execute']) return null;
    const git = plugin.local?.git;

    function edit(value: string) {
        setInput(value);
        setError('');
        setOutput(null);
    }

    async function run() {
        if (running || tooLong) return;
        setRunning(true);
        setError('');
        setOutput(null);
        try {
            setOutput(await RunLocalPlugin(id, revision, input));
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setRunning(false);
        }
    }

    return (
        <section aria-label={plugin.name} className="flex flex-col h-full min-w-0 bg-background text-text overflow-y-auto">
            <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2 min-h-14 titlebar-drag">
                <CommandLineIcon aria-hidden className="size-5 text-primary" />
                <h2 className="text-lg font-semibold break-all">{plugin.name}</h2>
                <span className="text-xs text-text-muted break-all">{git ? git.repository + ' @ ' + git.commit.slice(0, 10) : plugin.local?.file}</span>
                <div className="flex items-center gap-2 ml-auto">
                    <button type="button" disabled={running} onClick={() => edit('')}
                        className="border border-border rounded-md px-3 py-1.5 text-sm hover:bg-surface disabled:opacity-50">Clear</button>
                    <button type="button" disabled={running || tooLong} onClick={run}
                        className="flex items-center gap-1.5 bg-primary text-[var(--color-on-primary)] rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50">
                        <PlayIcon aria-hidden className="size-4" />{running ? 'Running…' : 'Run'}
                    </button>
                </div>
            </header>
            <div className="flex flex-col flex-1 gap-3 p-4 text-sm">
                <p className="break-words">{plugin.description}</p>
                <p className="flex items-start gap-2 text-[13px] text-text-muted">
                    <ShieldCheckIcon aria-hidden className="size-4 shrink-0 mt-0.5" />
                    Only the text you submit goes to this WebAssembly tool. Leaving the page clears both fields.
                </p>
                <div className="grid grid-cols-1 lg:grid-cols-2 flex-1 gap-3">
                    <div className="flex flex-col rounded-lg border border-border overflow-hidden min-h-48">
                        <div className="flex items-center justify-between gap-2 bg-surface border-b border-border px-3 py-2">
                            <label className="font-medium" htmlFor="tool-input">Input</label>
                            <span id="tool-size" className={tooLong ? 'text-xs text-[var(--color-error)]' : 'text-xs text-text-muted'}>
                                {tooLong ? 'Too long · ' : ''}{bytes.toLocaleString()} / {maxBytes.toLocaleString()} bytes
                            </span>
                        </div>
                        <textarea id="tool-input" className="flex-1 min-h-40 w-full resize-none bg-background p-3 font-mono focus:outline-none focus:ring-1 focus:ring-inset focus:ring-primary"
                            aria-describedby="tool-size" aria-invalid={tooLong} value={input} readOnly={running}
                            placeholder="Enter or paste text" spellCheck={false} autoCapitalize="off" autoCorrect="off"
                            onChange={event => edit(event.target.value)} />
                    </div>
                    <div className="flex flex-col rounded-lg border border-border overflow-hidden min-h-48">
                        <div className="bg-surface font-medium border-b border-border px-3 py-2">Output</div>
                        {error ? <p className="p-3 text-[var(--color-error)]" role="alert">{error}</p>
                            : <output aria-label="Output" className="p-3 font-mono whitespace-pre-wrap break-all select-text overflow-auto">
                                {output || <span className="font-sans text-text-muted">{running ? 'Running…'
                                    : output === null ? 'Run the tool to see its output.' : 'The tool returned empty text.'}</span>}
                            </output>}
                    </div>
                </div>
            </div>
        </section>
    );
}
