import { useLayoutEffect, useRef, useState } from 'react';
import {
    ArrowPathIcon, ChevronRightIcon, CodeBracketIcon, DocumentPlusIcon, FolderOpenIcon, TrashIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import type { app } from 'wailsjs/go/models';
import FolderReview from './FolderReview';
import { disableEffect } from './pluginSettingsModel';
import { OpenLocalPluginFolder, RemoveLocalPlugin, PreviewLocalPluginRescan } from 'wailsjs/go/app/App';
import { reviewGitPlugin, reviewPluginFile, type PluginReview } from './localPluginSources';
import PluginReviewPanel, { type ReviewActions } from './PluginReviewPanel';
import { usePluginPreferences } from './PluginHost';
import type { PluginStatus } from './runtime';

function detail(err: unknown) {
    return err instanceof Error ? err.message : String(err);
}

export function RemoveLocalPluginButton({ plugin, onRemoved }: { plugin: PluginStatus; onRemoved: () => void }) {
    const { saving, update } = usePluginPreferences();
    const [confirm, setConfirm] = useState(false);
    const [error, setError] = useState('');
    const { local } = plugin;
    if (!local || plugin.readOnlyReason) return null;

    async function remove(revision: string) {
        try {
            await update(plugin.id, () => RemoveLocalPlugin(plugin.id, revision));
            onRemoved();
        } catch (err) {
            setError(detail(err));
        }
    }

    if (!confirm) return (
        <button className="plugin-action mt-3" type="button" disabled={!!saving} onClick={() => setConfirm(true)}>
            <TrashIcon className="size-4" aria-hidden />Remove…
        </button>
    );
    return (
        <div className="mt-3" data-escape-scope onKeyDown={event => {
            if (event.key === 'Escape') { event.stopPropagation(); setConfirm(false); }
        }}>
            <p className="text-text">Remove {plugin.name}? {local.version
                ? 'This clears its pin, permissions and saved releases.'
                : 'Its file will move aside with a .removed extension and permissions will clear.'}
                {local.kind === 'text-editor' && ' Saved drafts stay on this device.'}</p>
            {plugin.active && <p className="plugin-warning">{disableEffect(plugin.id, local)}</p>}
            {error && <p role="alert" className="plugin-error">{error}</p>}
            <div className="flex flex-wrap gap-2 mt-2">
                <button className="plugin-action" type="button" autoFocus disabled={!!saving} onClick={() => {
                    setConfirm(false);
                    setError('');
                }}>Cancel</button>
                <button className="plugin-action plugin-error" type="button" disabled={!!saving}
                    onClick={() => remove(local.revision)}>Remove plugin</button>
            </div>
        </div>
    );
}


// Both manual sources use the same review as catalog releases.
export function AdvancedPluginSources({ onCancel, onInstalled, onRescan, readOnlyReason, folder }: ReviewActions & {
    onRescan: () => void;
    folder?: string;
    readOnlyReason?: string;
}) {
    const { saving } = usePluginPreferences();
    const [scan, setScan] = useState<app.LocalPluginScan>();
    const [review, setReview] = useState<PluginReview>();
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');
    const picker = useRef<HTMLInputElement>(null);
    const fileButton = useRef<HTMLButtonElement>(null);
    const source = useRef<HTMLButtonElement | null>(null);
    const panel = useRef<HTMLElement>(null);
    const busy = !!saving || checking;
    const locked = !!readOnlyReason;

    useLayoutEffect(() => {
        if (review || scan) return;
        (source.current ?? fileButton.current)?.focus({ preventScroll: true });
        panel.current?.scrollIntoView({ block: 'nearest' });
    }, [review, scan]);

    async function check(read: () => Promise<PluginReview | null>) {
        if (busy || locked) return;
        setChecking(true);
        setError('');
        try {
            const selected = await read();
            if (selected) setReview(selected);
            else source.current?.focus();
        } catch (err) {
            setError(detail(err));
            source.current?.focus();
        } finally {
            setChecking(false);
        }
    }

    async function rescan() {
        if (busy) return;
        setChecking(true);
        setError('');
        try {
            setScan(await PreviewLocalPluginRescan());
        } catch (err) {
            setError('Could not preview the folder. ' + detail(err));
        } finally {
            setChecking(false);
        }
    }

    return <>
        <section ref={panel} role="region" tabIndex={-1} aria-label="Advanced plugin tools" hidden={!!review || !!scan}
            className="plugin-install plugin-details" data-escape-scope
            onKeyDown={event => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    event.preventDefault();
                    if (!busy) onCancel();
                }
            }}>
            <div className="flex items-center justify-between gap-2">
                <h4 className="font-semibold text-base text-text">Import a plugin</h4>
                <button type="button" aria-label="Cancel" title="Cancel" className="plugin-dismiss" disabled={busy} onClick={onCancel}>
                    <XMarkIcon className="size-4" aria-hidden />
                </button>
            </div>
            <p className="mt-1 mb-4">Use a local copy for development or testing. Imports are updated manually and have no catalog version history.</p>
            {readOnlyReason && <p className="plugin-warning mb-2">{readOnlyReason}</p>}
            <input hidden ref={picker} type="file" accept=".json,.yaml,.yml,.wasm" aria-label="Plugin file"
                onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void check(() => reviewPluginFile(file.name, file));
                }} />
            <div className="plugin-sources">
                <button type="button" ref={fileButton} className="plugin-choice" aria-disabled={busy || locked}
                    onClick={event => {
                        if (busy || locked) return;
                        source.current = event.currentTarget;
                        source.current.focus();
                        setError('');
                        picker.current?.click();
                    }}>
                    <DocumentPlusIcon aria-hidden className="plugin-source-icon" />
                    <span><strong>Choose a file</strong>Nonempty JSON, YAML or compiled WebAssembly · up to 64 KiB</span>
                    <ChevronRightIcon className="size-4" aria-hidden />
                </button>
                <button type="button" className="plugin-choice" aria-disabled={busy || locked}
                    onClick={event => {
                        if (busy || locked) return;
                        source.current = event.currentTarget;
                        void check(reviewGitPlugin);
                    }}>
                    <CodeBracketIcon aria-hidden className="plugin-source-icon" />
                    <span><strong>Local Git checkout</strong>Choose a tracked plugin file at HEAD. Staged and unstaged changes are ignored.</span>
                    <ChevronRightIcon className="size-4" aria-hidden />
                </button>
            </div>
            {checking && <p className="mt-2" role="status">Checking plugin…</p>}
            {error && <p className="plugin-error mt-2" role="alert">{error}</p>}
            <div className="plugin-access mb-2">
                <h5 className="text-text font-semibold text-sm">Plugins folder</h5>
                {folder && <code className="block mt-1 text-xs">{folder}</code>}
                <p className="my-2">Preview changes across the whole folder. New and changed imports start disabled with permissions off.</p>
                <div className="plugin-actions">
                    <button type="button" className="plugin-action" onClick={async () => {
                        setError('');
                        try { await OpenLocalPluginFolder(); } catch (err) { setError('Could not open the folder. ' + detail(err)); }
                    }}>
                        <FolderOpenIcon className="size-4" aria-hidden />Open folder
                    </button>
                    <button type="button" className="plugin-action" aria-disabled={busy} onClick={event => { source.current = event.currentTarget; void rescan(); }}>
                        <ArrowPathIcon className="size-4" aria-hidden />Preview rescan
                    </button>
                </div>
            </div>
        </section>
        {scan && <FolderReview initial={scan} readOnlyReason={readOnlyReason} back={() => setScan(undefined)} applied={onRescan} />}
        {review && <PluginReviewPanel manual={review} onInstalled={onInstalled}
            onBack={() => setReview(undefined)} onCancel={onCancel} />}
    </>;
}
