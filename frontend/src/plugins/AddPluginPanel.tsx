import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
    ArrowLeftIcon, ArrowPathIcon, ChevronRightIcon, CommandLineIcon, DocumentTextIcon, LinkIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { PreviewLocalPluginFromURL, PreviewLocalPluginURLAsset } from 'wailsjs/go/app/App';
import type { app } from 'wailsjs/go/models';
import { linkHint } from './pluginReviewModel';
import { reviewDownload, type PluginReview } from './localPluginSources';
import PluginCatalog from './PluginCatalog';
import { usePluginPreferences } from './PluginHost';
import PluginReviewPanel, { type ReleaseSelection, type ReviewActions } from './PluginReviewPanel';
import type { CatalogItem } from './usePluginManager';

type Review = { manual: PluginReview } | { release: ReleaseSelection };

export default function AddPluginPanel({ items, manage, onCancel, onInstalled }: ReviewActions & {
    items: CatalogItem[];
    manage: (id: string) => void;
}) {
    const { plugins, saving } = usePluginPreferences();
    const [address, setAddress] = useState('');
    const [menu, setMenu] = useState<app.LocalPluginURLReview>();
    const [review, setReview] = useState<Review>();
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');
    const input = useRef<HTMLInputElement>(null);
    const panel = useRef<HTMLElement>(null);
    const last = useRef<HTMLButtonElement | null>(null);
    const help = useId();
    const busy = checking || !!saving;
    const hint = linkHint(address);

    useLayoutEffect(() => {
        if (review) return;
        const target = last.current?.isConnected ? last.current
            : menu ? panel.current?.querySelector<HTMLButtonElement>('.plugin-choice') : input.current;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
    }, [menu, review]);

    async function check(asset?: string) {
        if (busy || !address.trim()) return;
        setAddress(address.trim());
        setChecking(true);
        setError('');
        try {
            const result = menu && asset
                ? await PreviewLocalPluginURLAsset(menu.token, asset)
                : await PreviewLocalPluginFromURL(address.trim());
            if (result?.assets?.length && !asset) {
                if (!result.token || !result.repository || !result.tag) throw new Error('The release identity is incomplete. Check the link again.');
                last.current = null;
                setMenu(result);
            } else {
                setReview({ manual: reviewDownload(result, plugins) });
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            if (!menu) input.current?.focus();
        } finally {
            setChecking(false);
        }
    }

    return <>
        <section ref={panel} aria-label="Add plugin" className="plugin-details plugin-install" hidden={!!review}
            data-escape-scope onKeyDown={event => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    onCancel();
                }
            }}>
            <div className="flex items-center justify-between gap-2">
                <h4 className="text-base font-semibold text-text">{menu ? 'Choose a plugin file' : 'Add plugin'}</h4>
                <button type="button" className="plugin-dismiss" aria-label="Cancel" title="Cancel" onClick={onCancel}>
                    <XMarkIcon className="size-4" aria-hidden />
                </button>
            </div>
            {menu ? <>
                <p className="mt-2 plugin-route">GitHub · <strong className="text-text">{menu.repository}</strong> · {menu.tag}</p>
                <p className="my-3">Select a published file to check its contents, compatibility and requested access.</p>
                <div className="grid gap-2">
                    {menu.assets?.map(asset => {
                        const wasm = asset.name.toLowerCase().endsWith('.wasm');
                        const Icon = wasm ? CommandLineIcon : DocumentTextIcon;
                        return <button type="button" key={asset.name} className="plugin-choice" aria-disabled={busy}
                            onClick={event => {
                                if (busy) return;
                                last.current = event.currentTarget;
                                void check(asset.name);
                            }}>
                            <Icon aria-hidden className="plugin-source-icon" />
                            <span><strong>{asset.name}</strong>{wasm ? 'Executable · WebAssembly'
                                : asset.name.toLowerCase().endsWith('.json') ? 'JSON' : 'YAML'} · {asset.size.toLocaleString()} bytes</span>
                            <ChevronRightIcon aria-hidden className="size-4" />
                        </button>;
                    })}
                </div>
                <button type="button" className="plugin-back mt-2" disabled={busy} onClick={() => {
                    last.current = null;
                    setMenu(undefined);
                    setError('');
                }}><ArrowLeftIcon className="size-4" aria-hidden />Change URL</button>
            </> : <>
                <p id={help} className="mt-2">Paste a public HTTPS file, GitHub repository or release link.</p>
                <form className="plugin-link-form" noValidate onSubmit={event => {
                    event.preventDefault();
                    void check();
                }}>
                    <label className="plugin-filter">
                        <LinkIcon aria-hidden className="size-4" />
                        <input type="url" ref={input} aria-label="Plugin URL" aria-describedby={help}
                            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
                            placeholder="https://…" value={address} readOnly={busy}
                            onChange={event => { setAddress(event.target.value); setError(''); }} />
                    </label>
                    <button className="plugin-action plugin-primary" type="submit" disabled={busy || !address.trim()}>
                        Continue<ChevronRightIcon className="size-4" aria-hidden />
                    </button>
                </form>
                {hint && !error && <p className="plugin-route" role="status">{hint}</p>}
                <div className="plugin-source-help">
                    <div><LinkIcon aria-hidden /><span><strong>GitHub releases</strong>
                        Repository links open the latest release. A release link selects its tag.</span></div>
                    <div><DocumentTextIcon aria-hidden /><span><strong>Plugin files</strong>
                        JSON, YAML or compiled WebAssembly (.wasm) up to 64 KiB. No source build is needed.</span></div>
                </div>
                <p className="mt-3">Continue checks the file. You’ll review its source and permissions before installation.</p>
            </>}
            {checking && <p className="flex items-center gap-2 mt-2" role="status">
                <ArrowPathIcon aria-hidden className="size-4 motion-safe:animate-spin" />{menu ? 'Checking file…' : 'Checking link…'}
            </p>}
            {error && <p role="alert" className="mt-2 plugin-error">{error}</p>}
            {!menu && items.length > 0 && <details className="plugin-examples" onClick={event => {
                if (event.target instanceof Element) last.current = event.target.closest('button');
            }}>
                <summary>Offline examples ({items.length})</summary>
                <fieldset disabled={busy}>
                    <PluginCatalog items={items} review={release => setReview({ release })} manage={manage} />
                </fieldset>
            </details>}
        </section>
        {review && <PluginReviewPanel {...review} onBack={() => setReview(undefined)}
            onCancel={onCancel} onInstalled={onInstalled} />}
    </>;
}
