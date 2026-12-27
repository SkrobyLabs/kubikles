import React, { useCallback, useEffect, useRef, useState } from 'react';
import { HelmTemplateRelease, HelmDryRunUpgrade } from 'wailsjs/go/app/App';
import Editor from '@monaco-editor/react';
import { useK8s } from '~/context';
import { ReadNotice, useRelated } from '~/components/shared/inspection/related';
import { ChangeReview, Artifact } from './ChangeReview';
import { rendering, maskedNotes } from './manifestReview';
import './helm.css';

export default function HelmPreviewDialog({ release, upgradeOpts, onClose }: {
    release: any; upgradeOpts: any; onClose: () => void;
}) {
    const [mode, setMode] = useState<'template' | 'dryrun'>('dryrun');
    const [source, showSource] = useState(false);
    const [copy, setCopy] = useState('');
    const { currentContext } = useK8s();
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);
    const result = useRelated([release.namespace, release.name, mode, upgradeOpts.version].join('/'), true, async () => {
        try {
            const raw = mode === 'template'
                ? await HelmTemplateRelease(release.name, release.namespace, upgradeOpts)
                : await HelmDryRunUpgrade(release.namespace, release.name, upgradeOpts);
            if (mode === 'dryrun' && typeof raw?.currentManifest !== 'string') throw new Error();
            const rendered = mode === 'template' ? raw?.manifests : raw?.proposedManifest;
            if (typeof rendered !== 'string') throw new Error();
            return {
                current: mode === 'dryrun' ? rendering(raw.currentManifest, release.namespace) : undefined,
                proposed: rendering(rendered, release.namespace),
                notes: maskedNotes(raw.notes || ''),
            };
        } catch (cause) {
            const denied = /forbidden|denied|unauthorized/i.test(String(cause));
            throw new Error((denied ? 'Access denied. ' : '') + (mode === 'template'
                ? 'Could not render the chart. Check the version, source and values.'
                : 'Incomplete checks. Helm could not compare this release. Try a local template or retry.'));
        }
    });
    const view = result.value;
    const lineDiff = view?.current && computeDiffSummary(view.current.text, view.proposed.text);
    return <dialog className="helm-preview object-details bg-background text-gray-200" ref={dialog}
        onCancel={onClose} aria-label="Preview changes">
        <div className="flex flex-col h-full min-h-0">
            <header className="object-heading">
                <div className="object-heading-content">
                    <h2 className="object-title">Preview changes · {release.name}
                        <span className="object-subtitle">{currentContext} / {release.namespace} / {upgradeOpts.chartName} {upgradeOpts.version}</span>
                    </h2>
                    <div className="workspace-segment">
                        <button aria-pressed={mode === 'dryrun'} onClick={() => { setMode('dryrun'); setCopy(''); }}>Dry run</button>
                        <button aria-pressed={mode === 'template'} onClick={() => { setMode('template'); setCopy(''); }}>Template</button>
                    </div>
                    <button className="workspace-control" onClick={onClose}>Close</button>
                </div>
                <div className="object-tabs">
                    <button aria-pressed={!source} onClick={() => showSource(false)}>Resources</button>
                    <button aria-pressed={source} onClick={() => showSource(true)}>{mode === 'dryrun' ? 'Side by side' : 'YAML'}</button>
                    <button disabled={!view?.proposed.text} onClick={async () => {
                        try { await navigator.clipboard.writeText(view!.proposed.text); setCopy('Copied'); }
                        catch { setCopy('Copy unavailable'); }
                    }}>{copy || 'Copy masked YAML'}</button>
                </div>
            </header>
            <div className="min-h-0 flex-1 flex flex-col overflow-auto p-4">
                <ReadNotice state={result} resource="Helm preview" />
                {view && <>
                    <p className="inspection-message">{mode === 'template'
                        ? 'Local rendering uses chart defaults and supplied values. Reused live values and cluster checks are excluded.'
                        : 'Helm dry run with ' + (upgradeOpts.reuseValues ? 'existing overrides' : upgradeOpts.resetValues ? 'reset defaults and supplied values' : 'supplied values') + '.'}</p>
                    {!source && <div>
                        <ChangeReview current={view.current} proposed={view.proposed} left="Current" />
                        {view.notes && <details><summary className="inspection-summary">Notes</summary><Artifact value={view.notes} /></details>}
                    </div>}
                    {source && view.current && <div className="flex flex-col flex-1 min-h-0">
                        {lineDiff && <p className="inspection-message">Masked YAML · +{lineDiff.added} / −{lineDiff.removed} lines</p>}
                        <DiffView original={view.current.text} modified={view.proposed.text} />
                    </div>}
                    {source && !view.current && <div className="flex-1 min-h-0">
                        <Editor language="yaml" theme="vs-dark" value={view.proposed.text}
                            options={{ readOnly: true, minimap: { enabled: false }, automaticLayout: true, fontSize: 13, folding: true }} />
                    </div>}
                </>}
            </div>
        </div>
    </dialog>;
}

// DiffView renders a side-by-side diff using two Monaco editors with synchronized scrolling
function DiffView({ original, modified }: { original: string; modified: string }) {
    const leftEditorRef = useRef<any>(null);
    const rightEditorRef = useRef<any>(null);
    const isSyncing = useRef(false);

    // Synchronized scrolling between the two editors
    const syncScroll = useCallback((source: 'left' | 'right') => {
        if (isSyncing.current) return;
        isSyncing.current = true;

        const sourceEditor = source === 'left' ? leftEditorRef.current : rightEditorRef.current;
        const targetEditor = source === 'left' ? rightEditorRef.current : leftEditorRef.current;

        if (sourceEditor && targetEditor) {
            const scrollTop = sourceEditor.getScrollTop();
            targetEditor.setScrollTop(scrollTop);
        }

        requestAnimationFrame(() => { isSyncing.current = false; });
    }, []);

    // Compute inline diff decorations
    const leftDecorations = useRef<any[]>([]);
    const rightDecorations = useRef<any[]>([]);

    const computeDecorations = useCallback((monacoInstance: any) => {
        if (!monacoInstance) return;

        const origLines = original.split('\n');
        const modLines = modified.split('\n');

        const leftDecs: any[] = [];
        const rightDecs: any[] = [];

        // Simple line-by-line comparison for decoration coloring
        const maxLen = Math.max(origLines.length, modLines.length);
        for (let i = 0; i < maxLen; i++) {
            const origLine = origLines[i];
            const modLine = modLines[i];

            if (origLine === undefined && modLine !== undefined) {
                // Added line
                rightDecs.push({
                    range: new monacoInstance.Range(i + 1, 1, i + 1, 1),
                    options: {
                        isWholeLine: true,
                        className: 'diff-line-added',
                        linesDecorationsClassName: 'diff-glyph-added',
                    }
                });
            } else if (modLine === undefined && origLine !== undefined) {
                // Removed line
                leftDecs.push({
                    range: new monacoInstance.Range(i + 1, 1, i + 1, 1),
                    options: {
                        isWholeLine: true,
                        className: 'diff-line-removed',
                        linesDecorationsClassName: 'diff-glyph-removed',
                    }
                });
            } else if (origLine !== modLine) {
                // Changed line
                leftDecs.push({
                    range: new monacoInstance.Range(i + 1, 1, i + 1, 1),
                    options: {
                        isWholeLine: true,
                        className: 'diff-line-removed',
                        linesDecorationsClassName: 'diff-glyph-removed',
                    }
                });
                rightDecs.push({
                    range: new monacoInstance.Range(i + 1, 1, i + 1, 1),
                    options: {
                        isWholeLine: true,
                        className: 'diff-line-added',
                        linesDecorationsClassName: 'diff-glyph-added',
                    }
                });
            }
        }

        leftDecorations.current = leftDecs;
        rightDecorations.current = rightDecs;
    }, [original, modified]);

    return (
        <div className="flex-1 flex flex-col overflow-hidden">
            {/* Labels */}
            <div className="flex border-b border-border shrink-0">
                <div className="flex-1 px-3 py-1.5 text-xs font-medium text-red-400 bg-red-500/10 border-r border-border">
                    Current (deployed)
                </div>
                <div className="flex-1 px-3 py-1.5 text-xs font-medium text-green-400 bg-green-500/10">
                    Proposed (dry-run)
                </div>
            </div>
            {/* Editors */}
            <div className="flex-1 flex overflow-hidden">
                <div className="flex-1 border-r border-border">
                    <Editor
                        height="100%"
                        language="yaml"
                        value={original}
                        theme="vs-dark"
                        onMount={(editor, monaco) => {
                            leftEditorRef.current = editor;
                            computeDecorations(monaco);
                            editor.createDecorationsCollection(leftDecorations.current);
                            editor.onDidScrollChange(() => syncScroll('left'));
                        }}
                        options={{
                            readOnly: true,
                            minimap: { enabled: false },
                            scrollBeyondLastLine: false,
                            fontSize: 12,
                            lineNumbers: 'on',
                            renderLineHighlight: 'none',
                            automaticLayout: true,
                            wordWrap: 'off',
                            folding: true,
                            foldingStrategy: 'indentation',
                            glyphMargin: true,
                        }}
                    />
                </div>
                <div className="flex-1">
                    <Editor
                        height="100%"
                        language="yaml"
                        value={modified}
                        theme="vs-dark"
                        onMount={(editor, monaco) => {
                            rightEditorRef.current = editor;
                            computeDecorations(monaco);
                            editor.createDecorationsCollection(rightDecorations.current);
                            editor.onDidScrollChange(() => syncScroll('right'));
                        }}
                        options={{
                            readOnly: true,
                            minimap: { enabled: false },
                            scrollBeyondLastLine: false,
                            fontSize: 12,
                            lineNumbers: 'on',
                            renderLineHighlight: 'none',
                            automaticLayout: true,
                            wordWrap: 'off',
                            folding: true,
                            foldingStrategy: 'indentation',
                            glyphMargin: true,
                        }}
                    />
                </div>
            </div>
        </div>
    );
}

// Simple diff summary: count lines added, removed, changed
function computeDiffSummary(original: string, modified: string) {
    const origLines = original.split('\n');
    const modLines = modified.split('\n');

    let added = 0;
    let removed = 0;
    let changed = 0;

    const maxLen = Math.max(origLines.length, modLines.length);
    for (let i = 0; i < maxLen; i++) {
        const origLine = origLines[i];
        const modLine = modLines[i];

        if (origLine === undefined && modLine !== undefined) added++;
        else if (modLine === undefined && origLine !== undefined) removed++;
        else if (origLine !== modLine) changed++;
    }

    return { added, removed, changed };
}
