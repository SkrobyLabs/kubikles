import { languageLabels } from './manifest';
import type { PluginReview } from './localPluginSources';
import type { PluginStatus } from './runtime';

export function TechnicalDetails({ plugin }: { plugin: PluginStatus }) {
    const { local } = plugin;
    if (!local) return null;
    return <>
        <div><dt>Plugin ID</dt><dd><code>{plugin.id}</code> · API {plugin.apiVersion}</dd></div>
        {local.id !== local.id.toLowerCase() && <div><dt>Declared ID</dt><dd><code>{local.id}</code></dd></div>}
        <div><dt>Permission IDs</dt><dd><code>{Object.keys(plugin.permissions ?? {}).sort().join(', ') || 'None'}</code></dd></div>
        {local.version && <div><dt>Release file</dt><dd>{local.sourceFile}</dd></div>}
        {local.download && <>
            {local.download.repository && <div><dt>Source URL</dt><dd><code>{local.download.url}</code></dd></div>}
            {local.download.deliveryHost && <div><dt>Downloaded from</dt><dd>{local.download.deliveryHost}</dd></div>}
        </>}
        <div><dt>SHA-256</dt><dd><code>{local.revision}</code></dd></div>
    </>;
}

export function LocalDetails({ plugin, review }: { plugin: PluginStatus; review?: PluginReview }) {
    const { local } = plugin;
    if (!local) return null;
    const { download } = local;
    const languages = local.languages?.map(key => languageLabels[key as keyof typeof languageLabels]);
    return <>
        {download ? <>
            <div><dt>Source</dt><dd>{download.repository
                ? <>GitHub · <strong>{download.repository}</strong> · {download.tag} · {local.sourceFile}</>
                : <code>{download.url}</code>}</dd></div>
            <div><dt>Integrity</dt><dd>{download.digestVerified
                ? 'SHA-256 matches the GitHub release asset.'
                : 'SHA-256 computed locally. Publisher unverified.'}</dd></div>
            {review && <div><dt>Updates</dt><dd>{download.repository
                ? 'Checks the latest GitHub release when requested.' : 'Checks this URL for changes when requested.'}</dd></div>}
        </> : local.version ? <div><dt>Source</dt><dd>{local.retained
            ? 'Saved release · v' + local.version + ' · SHA-256 checked against the local installation record'
            : 'Kubikles catalog · v' + local.version + ' · SHA-256 checked'}</dd></div>
            : local.git ? <>
                <div><dt>Local Git</dt><dd>{local.git.repository} / {local.git.path}</dd></div>
                <div><dt>Commit</dt><dd><code>{local.git.commit}</code>
                    {review && <p>Only this commit’s copy will be installed. Later changes won’t affect it.</p>}
                </dd></div>
            </> : <div><dt>Source</dt><dd>{review?.fileName ?? local.sourceFile ?? 'Plugins folder'} · Manual import</dd></div>}
        {!local.version && <div><dt>Updates</dt><dd>Managed manually. Publisher and release history are unavailable.</dd></div>}
        {!review && !local.version && <div><dt>Installed file</dt><dd>{local.file}</dd></div>}
        {local.kind === 'text-editor' && <div><dt>Text editor</dt><dd>Diagnostics · {languages?.join(', ')}</dd></div>}
        {local.kind === 'wasm-tool' && <div><dt>Executable tool</dt>
            <dd>WebAssembly · 64 KiB of linear memory · 250 ms per run</dd></div>}
        {local.kind === 'issue-rule' && <>
            <div><dt>Issue Detector rule</dt><dd>Check {local.field} on {local.resource} · {local.severity}</dd></div>
            <div><dt>Finding</dt><dd>{local.message}</dd></div>
            {local.suggestedFix && <div><dt>Suggested fix</dt><dd>{local.suggestedFix}</dd></div>}
        </>}
    </>;
}
