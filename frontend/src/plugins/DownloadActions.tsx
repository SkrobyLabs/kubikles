import { useRef, useState } from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { CheckLocalPluginURLUpdate } from 'wailsjs/go/app/App';
import { reviewDownload, reviewRelease, type PluginReview } from './localPluginSources';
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

    async function check(previous?: string) {
        if (!local || busy || local.pinned) return;
        setCurrent(false);
        setChecking(true);
        setError('');
        try {
            let selection: PluginReview;
            if (previous) {
                const saved = await reviewRelease(id, previous, local.revision);
                selection = { ...saved, current: plugin, action: 'Roll back' };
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
                {local.previousVersion && <button type="button" className="plugin-action" disabled={busy}
                    onClick={() => check(local.previousVersion)}>Roll back to {local.previousVersion}…</button>}
            </>}
            <PinButton plugin={plugin} disabled={checking} />
            <span role="status" className="self-center">{local.pinned
                ? 'Pinned to ' + local.version + '. Unpin to change versions.'
                : checking ? 'Checking…' : current ? 'Up to date' : ''}</span>
            {error && <p role="alert" className="plugin-error basis-full">{error}</p>}
        </div>
    );
}
