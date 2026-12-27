import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeftIcon, ArrowPathIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { reviewBlocker } from './pluginReviewModel';
import { LocalDetails, ReviewIdentity, TechnicalDetails } from './LocalPluginDetails';
import { reviewRelease, type PluginReview } from './localPluginSources';
import { usePluginPreferences } from './PluginHost';
import { accessChanges, disableEffect, releaseAction, versionLabel } from './pluginSettingsModel';
import type { PluginStatus } from './runtime';
import type { CatalogItem } from './usePluginManager';

export type ReleaseSelection = { item: CatalogItem; version: string; current?: PluginStatus };
export interface ReviewActions {
    onCancel: () => void;
    onInstalled: (plugin: PluginStatus) => void;
}

type Selection = { release: ReleaseSelection; manual?: never } | { manual: PluginReview; release?: never };

export default function PluginReviewPanel({ release, manual, onBack, onCancel, onInstalled }: Selection & ReviewActions & {
    onBack: () => void;
}) {
    const { saving, update, plugins } = usePluginPreferences();
    const panel = useRef<HTMLElement>(null);
    const [version, setVersion] = useState(release?.version ?? '');
    const item = release?.item;
    const current = release?.current ?? manual?.current;
    const [preview, setPreview] = useState<PluginReview | undefined>(manual);
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    const selected = item?.releases.find(r => r.version === version);
    const choices = item?.releases.filter(v => v.version !== current?.local?.version) ?? [];
    const action = manual?.action ?? releaseAction(version, current?.local?.version);
    const installing = saving === '@install';
    const busy = !!saving;

    useLayoutEffect(() => {
        panel.current?.focus({ preventScroll: true });
        panel.current?.scrollIntoView({ block: 'start' });
    }, []);

    useEffect(() => {
        if (!item || !selected) return;
        let live = true;
        setPreview(undefined);
        setError('');
        reviewRelease(item.id, selected.version, current?.local?.revision ?? '').then(candidate => {
            if (candidate.plugin.local?.revision !== selected.revision) {
                throw new Error('The catalog checksum changed. Reopen the catalog before continuing.');
            }
            if (live) setPreview(candidate);
        }).catch(err => {
            if (live) setError(err instanceof Error ? err.message : String(err));
        });
        return () => { live = false; };
    }, [item, selected, current, retry]);

    // A newly selected version must never submit the preceding preview.
    const review = !item || preview?.plugin.local?.version === version ? preview : undefined;
    const blocked = item?.readOnlyReason || (review && reviewBlocker(review.plugin, current, plugins));
    const grants = review ? accessChanges(Object.keys(review.plugin.permissions ?? {}), current) : [];

    async function install() {
        if (busy || !review || blocked) return;
        setError('');
        try {
            await update('@install', review.install);
            onInstalled(review.plugin);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        }
    }

    return (
        <section ref={panel} role="region" tabIndex={-1} aria-label="Review plugin"
            className="plugin-install plugin-details" data-escape-scope
            onKeyDown={event => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                event.preventDefault();
                if (!installing) onCancel();
            }}>
            <button className="plugin-back" type="button" disabled={busy} onClick={onBack}>
                <ArrowLeftIcon className="size-4" aria-hidden />Back
            </button>
            <div className="plugin-review-title">
                <div>
                    <h4 className="text-base font-semibold text-text">{item?.name ?? review?.plugin.name}</h4>
                    {current?.local && <p className="pt-1">Installed {versionLabel(current.local)} → {manual ? versionLabel(manual.plugin.local) : 'v' + version}</p>}
                </div>
                {item && choices.length > 1 && <label className="flex items-center gap-2">
                    Version
                    <select className="plugin-version-select" value={version} disabled={busy}
                        onChange={event => { setError(''); setPreview(undefined); setVersion(event.target.value); }}>
                        {choices.map(v => (
                            <option key={v.version} value={v.version}>
                                {v.version}{v.version === item.latest ? ' · Latest' : v.version === current?.local?.previousVersion ? ' · Previous' : ''}
                            </option>
                        ))}
                    </select>
                </label>}
                {item && !current && choices.length === 1 && <span>Version {version}</span>}
            </div>
            {!review && !error && <p role="status">Checking compatibility and release contents…</p>}
            {review && <>
                <p className="mt-1">{review.plugin.description}</p>
                {current && <ReviewIdentity current={current} review={review} />}
                <dl className="mt-3">
                    {selected && <div><dt>Release notes</dt><dd>{selected.notes}</dd></div>}
                    <LocalDetails plugin={review.plugin} review={review} />
                    {!current && review.plugin.local && <div><dt>SHA-256</dt>
                        <dd><code>{review.plugin.local.revision.slice(0, 12)}…{review.plugin.local.revision.slice(-6)}</code></dd>
                    </div>}
                    {!blocked && <div><dt>Compatibility</dt>
                        <dd className="plugin-compatible">Compatible with this desktop · Plugin API {review.plugin.apiVersion}</dd>
                    </div>}
                </dl>
                <div className="plugin-access">
                    <h5 className="flex items-center gap-2 text-text text-sm font-semibold">
                        <ShieldCheckIcon className="size-4" aria-hidden />{current ? 'Permission changes' : 'Requested access'}
                    </h5>
                    {grants.length ? <dl>{grants.map(({ key, label, detail, change }) =>
                        <div key={key}>
                            <dt><span>{label}</span><small className="block font-normal mt-0.5">
                                {current && (Object.prototype.hasOwnProperty.call(current.permissions ?? {}, key)
                                    ? (current.permissions?.[key] ? 'Allowed' : 'Off') : 'Not requested')}
                                {current && ' → '}{change === 'Removed' ? 'Not requested' : 'Off after install'}
                            </small></dt>
                            <dd>{change && <span className={change === 'New' ? 'plugin-change is-new' : 'plugin-change'}>{change}</span>}
                                {change === 'Removed' ? 'This release no longer requests this permission.' : <>
                                    <strong>{review.plugin.local?.kind === 'text-editor' ? 'Optional.' : 'Required to run.'}</strong> {detail}
                                </>}</dd>
                        </div>)}</dl>
                        : <p className="mt-1">This plugin requests no permissions.</p>}
                </div>
                <details className="plugin-technical" key={version}>
                    <summary>Technical details</summary>
                    <dl>
                        <TechnicalDetails plugin={review.plugin} />
                        {current?.local && <div><dt>Current SHA-256</dt><dd><code>{current.local.revision}</code></dd></div>}
                    </dl>
                </details>
            </>}
            {(error || blocked) && <p className="plugin-error mt-2" role="alert">{error || blocked}</p>}
            {current?.local?.previousVersion && current.local.previousVersion !== review?.plugin.local?.version && review &&
                <p className="my-2">The saved copy of {current.local.previousVersion} will be replaced by the currently installed version.</p>}
            {current?.active && <p className="plugin-warning my-2">{disableEffect(current.id, current.local)}</p>}
            <div className="plugin-install-footer">
                <p className="flex-1 min-w-48">{current
                    ? 'Disables this plugin and clears its grants. Keeps ' + versionLabel(current.local) + ' available on this device.'
                    : 'Installs disabled with all permissions off.'}</p>
                <button type="button" className="plugin-action" disabled={installing} onClick={onCancel}>Cancel</button>
                {!review && error ? <button type="button" className="plugin-action" onClick={() => setRetry(n => n + 1)}>Retry</button>
                    : <button type="button" className="plugin-action plugin-primary" disabled={!!blocked || !review}
                        aria-disabled={!!blocked || busy || !review}
                        onClick={install}>
                        {installing && <ArrowPathIcon className="size-4 motion-safe:animate-spin" aria-hidden />}
                        {installing ? 'Applying…' : action}
                    </button>}
            </div>
        </section>
    );
}
