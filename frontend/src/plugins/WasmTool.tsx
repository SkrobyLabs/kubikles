import { useRef, useState } from 'react';
import { CommandLineIcon, PlayIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { RunLocalPlugin } from 'wailsjs/go/app/App';
import { useConfig } from '~/context';
import { diagnosticText } from '~/utils/diagnosticText';
import { usePlugins } from './PluginHost';
import { versionLabel } from './pluginSettingsModel';
import type { PluginStatus } from './runtime';
import './WasmTool.css';

const maxBytes = 16 * 1024;
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).length;

export default function WasmTool({ id, revision }: { id: string; revision: string }) {
    const { openConfigEditor } = useConfig();
    const plugin = usePlugins().statuses.find(p => p.id === id);
    const manage = () => openConfigEditor({ section: 'plugins' });
    if (!plugin?.active || !plugin.enabled || plugin.uiError || plugin.readOnlyReason || !plugin.permissions?.['wasm.execute'] ||
        plugin.local?.kind !== 'wasm-tool' || !revision || plugin.local.revision !== revision) {
        return <div className="inspection-message warning" role="alert">
            This revision isn’t available. Review the installed tool and its Run WebAssembly permission.
            <button type="button" className="inspection-link" onClick={manage}>Manage plugins</button>
        </div>;
    }
    // Closing the page, losing a grant or replacing a revision unmounts the
    // entire session. A late response cannot populate a different tool.
    return <ToolSession key={id + ':' + revision} plugin={plugin} manage={manage}/>;
}

function ToolSession({ plugin, manage }: { plugin: PluginStatus; manage: () => void }) {
    const [input, setInput] = useState('');
    const [result, setResult] = useState<{ submitted: string; text: string; ms: number }>();
    const [error, setError] = useState('');
    const [running, setRunning] = useState(false);
    const textarea = useRef<HTMLTextAreaElement>(null);
    const lock = useRef(false);
    const bytes = size(input);
    const tooLong = bytes > maxBytes;
    const local = plugin.local!;
    const source = local.git ? local.git.repository + ' / ' + local.git.path :
        local.download?.repository || local.download?.url || local.sourceFile || local.file;
    const output = result?.submitted === input ? result : undefined;

    function edit(text: string) {
        setInput(text);
        setError('');
        setResult(undefined);
    }

    async function run() {
        if (lock.current || tooLong) return;
        lock.current = true;
        setRunning(true);
        setError('');
        setResult(undefined);
        const start = performance.now();
        try {
            const text = await RunLocalPlugin(plugin.id, local.revision, input);
            setResult({ submitted: input, text, ms: Math.round(performance.now() - start) });
        } catch (err) {
            setError(diagnosticText(err instanceof Error ? err.message : String(err)));
        } finally {
            lock.current = false;
            setRunning(false);
        }
    }

    return <section aria-label={plugin.name} className="wasm-tool">
        <header className="workspace-page-head titlebar-drag">
            <CommandLineIcon aria-hidden/>
            <h1>{plugin.name}</h1>
            <button type="button" onClick={manage}>Manage plugins</button>
        </header>
        <div className="wasm-review">
            <p>{plugin.description}</p>
            <div className="inspection-line">
                <strong>WebAssembly</strong>
                <span>{local.version ? versionLabel(local) + (local.pinned ? ' · Pinned' : ' · Unpinned') : 'Manual import'}</span>
                <span className="inspection-good"><ShieldCheckIcon aria-hidden/>Run WebAssembly allowed</span>
                <span>16 KiB UTF-8 input · 250 ms per run</span>
            </div>
            <details>
                <summary>{diagnosticText(source)}{local.git && ' @ ' + local.git.commit.slice(0, 10)} · SHA-256 {local.revision.slice(0, 12)}…</summary>
                <p>Installed file · {local.file}</p>
                {local.git && <p>Git commit · <code>{local.git.commit}</code></p>}
                <p>SHA-256 · <code>{local.revision}</code></p>
                <p>Isolated memory · 64 KiB. No file, network or cluster access.</p>
            </details>
        </div>
        <div className="wasm-actions">
            <span>Only submitted text goes to the tool. Leaving clears input and output.</span>
            <button type="button" className="workspace-control" disabled={running} onClick={() => {
                edit('');
                textarea.current?.focus();
            }}>Clear</button>
            <button type="button" className="workspace-control primary" disabled={running || tooLong} onClick={run}>
                <PlayIcon aria-hidden/>{running ? 'Running…' : 'Run'}
            </button>
        </div>
        <div className="wasm-pair">
            <div>
                <header>
                    <label htmlFor="tool-input">Input</label>
                    <span id="tool-size" className={tooLong ? 'inspection-danger' : undefined}>
                        {tooLong ? 'Too long · ' : ''}{bytes.toLocaleString()} / {maxBytes.toLocaleString()} bytes
                    </span>
                </header>
                <textarea id="tool-input" ref={textarea} aria-describedby="tool-size" aria-invalid={tooLong}
                    value={input} readOnly={running} placeholder="Enter or paste text" spellCheck={false}
                    autoCapitalize="off" autoCorrect="off" autoComplete="off" onChange={e => edit(e.target.value)}/>
            </div>
            <div aria-busy={running}>
                <header>Output
                    <span>{output ? `${size(output.text).toLocaleString()} bytes · ${output.ms} ms` :
                        error ? 'Failed' : running ? 'Running…' : 'Waiting'}</span>
                </header>
                {error ? <p role="alert" className="inspection-danger">{error}</p> :
                    <output aria-label="Output">{output?.text || <span>{running ? 'Running…' :
                        output ? 'The tool returned empty text.' : 'Run the tool to see its output.'}</span>}</output>}
            </div>
        </div>
    </section>;
}
