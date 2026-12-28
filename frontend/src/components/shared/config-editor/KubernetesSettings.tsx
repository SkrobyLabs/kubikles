import { useEffect, useState } from 'react';
import { CancelConnectionTest, SelectKubeconfigFile, TestConnection } from 'wailsjs/go/app/App';
import { useConfig, useK8s, useUI } from '~/context';
import { configSchema } from '~/config/configSchema';
import { diagnosticText, failureStage } from '~/utils/diagnosticText';
import { restoreConnectionMode, restorePollingInterval } from '~/utils/streamingCompatibility';
import { overrideSetting, type ConnectionKey, type ContextOverrides } from '~/utils/contextPreferences';
import type { SettingsProps } from '~/plugins/runtime';
import ConfigField from './fields/ConfigField';

const fields: ConnectionKey[] = ['apiTimeoutMs', 'metricsPollIntervalMs', 'connectionTestTimeoutSeconds', 'nodeDebugImage'];
const schema = configSchema.kubernetes;

function KubeconfigFiles({ paths, onChange, focus }: {
    paths: string[]; onChange: (paths: string[]) => void; focus?: string;
}) {
    const [draft, preview] = useState<string[]>();
    const [error, warn] = useState('');
    const [waiting, busy] = useState(false);
    const items = draft ?? paths;

    async function add() {
        warn('');
        busy(true);
        try {
            const next = await SelectKubeconfigFile();
            if (!next) return;
            if (items.includes(next)) return warn('That file is already listed.');
            preview([...items, next]);
        } catch (reason) { warn(diagnosticText(String(reason))); }
        finally { busy(false); }
    }
    const move = (index: number, delta: number) => {
        const copy = [...items];
        copy.splice(index + delta, 0, ...copy.splice(index, 1));
        preview(copy);
    };
    return <details className="connection-files" data-setting="kubernetes.extraKubeconfigPaths"
        open={focus === 'kubernetes.extraKubeconfigPaths' || undefined}>
        <summary>Additional kubeconfigs · {paths.length}</summary>
        <p>~/.kube/config takes precedence, followed by the files in this order. Only add trusted files. Kubernetes may run a configured credential helper.</p>
        {items.map((path, index) => <div key={path} className="preference-example">
            <code className="flex-1 break-all">{path}</code>
            <button className="inspection-link" aria-label={'Move up ' + path} disabled={waiting || index === 0} onClick={() => move(index, -1)}>Up</button>
            <button className="inspection-link" aria-label={'Move down ' + path} disabled={waiting || index === items.length - 1} onClick={() => move(index, 1)}>Down</button>
            <button className="inspection-link" aria-label={'Remove ' + path} disabled={waiting}
                onClick={() => preview(items.filter(p => p !== path))}>Remove</button>
        </div>)}
        {error && <p role="alert">{error}</p>}
        {draft && <p className="inspection-message warning">This refreshes available contexts. Switch away and back to reload an open connection. Removed files stay on disk.</p>}
        <div className="inspection-line">
            <button className="workspace-control" disabled={waiting} onClick={add}>Choose kubeconfig</button>
            {draft && <>
                <button className="workspace-control" disabled={waiting} onClick={() => { preview(undefined); warn(''); }}>Cancel</button>
                <button className="workspace-control primary" disabled={waiting}
                    onClick={() => { onChange(draft); preview(undefined); warn(''); }}>Apply file order</button>
            </>}
        </div>
    </details>;
}

function ConnectionTest({ timeout, disabled }: { timeout: number; disabled: boolean }) {
    const [busy, pending] = useState(false);
    const [status, show] = useState('');
    async function test() {
        pending(true);
        show('Testing…');
        const start = performance.now();
        try {
            await TestConnection(timeout);
            show(`API reachable · ${Math.round(performance.now() - start)} ms`);
        } catch (reason) {
            show(/cancel/i.test(String(reason)) ? 'Test cancelled' : failureStage(String(reason)) + ' · ' + diagnosticText(String(reason)));
        } finally { pending(false); }
    }
    return <div className="connection-test">
        {busy ? <button className="workspace-control" onClick={() => CancelConnectionTest().catch(() => show('Unable to cancel the test'))}>Cancel test</button> :
            <button className="workspace-control" disabled={disabled} onClick={test}>Test connection</button>}
        <p role="status">{status}</p>
    </div>;
}

export default function KubernetesSettings({ config, onFieldChange, searchResults, focus }: SettingsProps & { focus?: string }) {
    const { contexts, currentContext, connectionMode, pollingInterval, isConnecting } = useK8s();
    const { closeConfigEditor } = useConfig();
    const { setActiveView } = useUI();
    const { contextOverrides: overrides = {}, extraKubeconfigPaths = [] } = config.kubernetes;
    const [name, select] = useState(currentContext || contexts[0] || '');
    const [customize, edit] = useState(focus === 'kubernetes.contextOverrides');
    const known = [...new Set([currentContext, ...contexts, ...Object.keys(overrides)].filter(Boolean))];
    const active = name === currentContext;
    const canOverride = !!name && !['prototype', 'constructor', '__proto__'].includes(name);
    const overridden: ContextOverrides[string] = canOverride && Object.prototype.hasOwnProperty.call(overrides, name) ? overrides[name] : {};
    const changed = Object.keys(overridden).length;
    const mode = active ? connectionMode : restoreConnectionMode(name);
    const poll = active ? pollingInterval : restorePollingInterval(name);
    const matches = searchResults?.kubernetes;
    const show = (key: string) => !matches || matches.includes('*') || matches.includes('contextOverrides') || matches.includes(key);
    const scoped = canOverride && customize;
    useEffect(() => {
        if (!known.includes(name)) select(known[0] || '');
    }, [contexts, currentContext, overrides, name]);

    function update(key: ConnectionKey, value: string | number) {
        if (!scoped) return onFieldChange('kubernetes.' + key, value);
        const next = overrideSetting(overrides, name, key, value === config.kubernetes[key] ? undefined : value);
        onFieldChange('kubernetes.contextOverrides', next);
    }

    return <section className="preference-section with-preview connection-preferences">
        <div className="preference-section-head">
            <h3>Kubernetes</h3>
            <p>Desktop defaults apply to every context unless a value is overridden. Comparing a context keeps your current cluster connected.</p>
        </div>
        <aside className="preference-preview">
            <h4>Compare settings</h4>
            <select className="workspace-control" value={name} aria-label="Compare context" disabled={!known.length}
                onChange={e => select(e.target.value)}>
                {!known.length && <option value="">No contexts</option>}
                {known.map(item => <option key={item} value={item}>{item}{item === currentContext ? ' · Active' : !contexts.includes(item) ? ' · Saved only' : ''}</option>)}
            </select>
            {name && <>
                <table aria-label="Effective connection settings">
                    <thead><tr><th>Setting</th><th>Desktop</th><th>Context</th></tr></thead>
                    <tbody>{fields.map(key => <tr key={key}>
                        <th>{schema[key].label}</th>
                        <td>{config.kubernetes[key]} {schema[key].unit}</td>
                        <td>{overridden[key] ?? config.kubernetes[key]} {schema[key].unit}
                            <small data-override={overridden[key] !== undefined}>{overridden[key] !== undefined ? 'Override' : 'Inherited'}</small>
                        </td>
                    </tr>)}</tbody>
                </table>
                <p>Resource updates · {mode === 'polling' ? `Poll every ${poll / 1000} s` : mode === 'streaming' ? 'Streaming' : 'Manual'}</p>
                <p>Transport · {config.performance.forceHttp1 ? 'HTTP/1.1' : 'Automatic'} · {config.performance.clientPoolSize} extra clients on reconnect</p>
                {active ? <>
                    <ConnectionTest key={name + ':' + (overridden.connectionTestTimeoutSeconds ?? config.kubernetes.connectionTestTimeoutSeconds)}
                        disabled={isConnecting} timeout={overridden.connectionTestTimeoutSeconds ?? config.kubernetes.connectionTestTimeoutSeconds}/>
                    <button className="inspection-link" onClick={() => { setActiveView('metrics-settings'); closeConfigEditor(); }}>Metrics sources</button>
                </> : <p>Switch to this context to test its connection or inspect metrics sources.</p>}
            </>}
        </aside>
        <div className="preference-fields">
            <div className="connection-scope" data-setting="kubernetes.contextOverrides">
                <div className="workspace-segment">
                    <button aria-pressed={!scoped} onClick={() => edit(false)}>Desktop defaults</button>
                    <button aria-pressed={scoped} disabled={!canOverride} onClick={() => edit(true)}>This context</button>
                </div>
                <p>{scoped ? `Editing ${name} · ${changed} overrides. Reset a field to inherit the desktop value.` :
                    'Changes apply to new requests, polling cycles, connection checks and shell setups.'}</p>
            </div>
            {fields.filter(show).map(key => {
                const initial = scoped ? config.kubernetes[key] : schema[key].default;
                const value = scoped ? overridden[key] ?? initial : config.kubernetes[key];
                return <ConfigField key={key + (scoped ? name : '')} path={'kubernetes.' + key}
                    schema={{ ...schema[key], default: initial }} isModified={scoped ? overridden[key] !== undefined : value !== initial}
                    value={value} onChange={next => update(key, next)}/>;
            })}
            {show('extraKubeconfigPaths') && !scoped && <KubeconfigFiles paths={extraKubeconfigPaths} focus={focus}
                onChange={next => onFieldChange('kubernetes.extraKubeconfigPaths', next)}/>}
        </div>
    </section>;
}
