import { languageLabels } from './manifest';
import type { PluginReview } from './localPluginSources';
import type { PluginStatus } from './runtime';

export function TechnicalDetails({ plugin }: { plugin: PluginStatus }) {
    const { local } = plugin;
    if (!local) return null;
    return <>
        <div><dt>Plugin ID</dt><dd><code>{plugin.id}</code> · API {plugin.apiVersion}</dd></div>
        <div><dt>Declared ID</dt><dd><code>{local.id}</code></dd></div>
        <div><dt>Permission IDs</dt><dd><code>{Object.keys(plugin.permissions ?? {}).sort().join(', ') || 'None'}</code></dd></div>
        {local.sourceFile && <div><dt>Release file</dt><dd>{local.sourceFile}</dd></div>}
        {local.version && local.file && <div><dt>Storage name</dt><dd><code>{local.file}</code></dd></div>}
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
                : 'SHA-256 computed locally. No published checksum was verified.'}</dd></div>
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
        {(!local.version || download) && <div><dt>Publisher</dt><dd>
            {download?.repository && <>GitHub account <bdi>{download.repository.split('/')[0]}</bdi> · </>}
            <span className="plugin-warning">Publisher unverified</span>
        </dd></div>}
        {!local.version && <div><dt>Updates</dt><dd>Managed manually. Publisher and release history are unavailable.</dd></div>}
        {!review && !local.version && <div><dt>Installed file</dt><dd>{local.file}</dd></div>}
        {!review && local.version && <div><dt>Recovery</dt><dd>
            {local.previousVersion ? 'Previous release · ' + local.previousVersion + (local.pinned ? ' · Unpin to review.' : '')
                : 'No previous release saved.'}
        </dd></div>}
        {local.kind === 'text-editor' && <div><dt>Text editor</dt><dd>Diagnostics · {languages?.join(', ')}</dd></div>}
        {local.kind === 'wasm-tool' && <div><dt>Executable tool</dt>
            <dd>WebAssembly · 16 KiB input · 64 KiB of linear memory · 250 ms per run</dd></div>}
        {local.kind === 'issue-rule' && <>
            <div><dt>Issue Detector rule</dt><dd>Check {local.field} on {local.resource} · {local.severity}</dd></div>
            <div><dt>Finding</dt><dd>{local.message}</dd></div>
            {local.suggestedFix && <div><dt>Suggested fix</dt><dd>{local.suggestedFix}</dd></div>}
        </>}
    </>;
}

function Identity({ plugin, title }: { plugin: PluginStatus; title: string }) {
    const { local } = plugin;
    if (!local) return null;
    const { download, git } = local;
    const source = download?.repository ? 'GitHub · ' + download.repository
        : download?.url ?? (git ? 'Git · ' + git.repository : local.version ? (local.retained ? 'Stored release' : 'Kubikles catalog') : 'Local file');
    return <div className="plugin-identity">
        <div><strong>{title}</strong><span>{local.version || git?.commit.slice(0, 12) || 'Manual import'}</span></div>
        <bdi>{source}</bdi>
        <span>{git?.path ?? local.sourceFile ?? local.file}</span>
        <code>SHA-256 · {local.revision.slice(0, 12)}…{local.revision.slice(-6)}</code>
    </div>;
}

export function ReviewIdentity({ current, review }: { current: PluginStatus; review: PluginReview }) {
    return <div className="plugin-identities">
        <Identity plugin={current} title="Installed" />
        <Identity plugin={review.plugin} title="Proposed" />
    </div>;
}
