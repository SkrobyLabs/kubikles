import { useRef, useState } from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { CheckLocalPluginURLUpdate } from 'wailsjs/go/app/App';
import { reviewDownload, reviewRelease, type PluginReview } from './localPluginSources';
import { downloadAction } from './pluginSettingsModel';
import { PinButton } from './PluginCatalog';
import { usePluginPreferences } from './PluginHost';
import type { PluginStatus } from './runtime';

export default function DownloadActions({ plugin, review }: {
    plugin: PluginStatus;
    review: (review: PluginReview) => void;
}) {
    const { saving } = usePluginPreferences();
    const [checking, setChecking] = useState(false);
    const [current, setCurrent] = useState(false);
    const [error, setError] = useState('');
    const actions = useRef<HTMLDivElement>(null);
    const { local, id } = plugin;
    if (!local?.download || plugin.readOnlyReason) return null;
    const busy = !!saving || checking;
    const previousAction = local.previousVersion && local.previousVersion !== local.version
        ? downloadAction(local.previousVersion, local.version ?? '', true) : undefined;

    async function check(previous?: string) {
        if (!local?.version || busy || local.pinned) return;
        setCurrent(false);
        setChecking(true);
        setError('');
        try {
            let selection: PluginReview;
            if (previous) {
                const saved = await reviewRelease(id, previous, local.revision);
                selection = { ...saved, current: plugin, action: previousAction || 'Restore saved copy' };
            } else {
                const result = await CheckLocalPluginURLUpdate(id, local.revision);
                if (!result) {
                    setCurrent(true);
                    return;
                }
                selection = reviewDownload(result, [plugin], plugin);
            }
            // A slow check must not take over the next panel the user opens.
            if (actions.current && !actions.current.closest('[hidden]')) review(selection);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setChecking(false);
        }
    }

    return (
        <div ref={actions} className="plugin-actions my-3">
            {!local.pinned && <>
                <button type="button" className="plugin-action" disabled={busy} onClick={() => check()}>
                    <ArrowPathIcon aria-hidden className={'size-4' + (checking ? ' motion-safe:animate-spin' : '')} />
                    Check for update
                </button>
                {previousAction && <button type="button" className="plugin-action" disabled={busy}
                    onClick={() => check(local.previousVersion)}>
                    {previousAction === 'Roll back' ? 'Roll back to ' : 'Restore saved copy · '}{local.previousVersion}…
                </button>}
            </>}
            <PinButton plugin={plugin} disabled={checking} />
            <span role="status" className="self-center">{local.pinned
                ? 'Pinned to ' + local.version + '. Unpin to change versions.'
                : checking ? 'Checking…' : current ? 'Up to date' : ''}</span>
            {error && <p role="alert" className="plugin-error basis-full">{error}</p>}
        </div>
    );
}
