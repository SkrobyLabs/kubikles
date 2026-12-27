import React, { useState, useCallback, useEffect, useRef } from 'react';
import { XMarkIcon, ArrowPathIcon, ExclamationTriangleIcon, ChevronDownIcon, ChevronRightIcon, DocumentTextIcon, Cog6ToothIcon, EyeIcon } from '@heroicons/react/24/outline';
import { UpgradeHelmRelease, GetHelmReleaseValues, GetHelmReleaseAllValues, HelmValidateValues } from 'wailsjs/go/app/App';
import { useChartSources } from './useChartSources';
import ValueComparison from './ValueComparison';
import './helm.css';
import { useK8s, useNotification, useTheme } from '~/context';
import SearchSelect from '~/components/shared/SearchSelect';
import DraftEditor from '~/components/shared/DraftEditor';
import HelmPreviewDialog from './HelmPreviewDialog';
// @ts-ignore
import yaml from 'js-yaml';

interface HelmUpgradeDialogProps {
    release: any;
    onClose: () => void;
    onSuccess: () => void;
}

export default function HelmUpgradeDialog({ release, onClose, onSuccess }: HelmUpgradeDialogProps) {
    const { currentContext } = useK8s();
    const { currentTheme } = useTheme();
    const { addNotification } = useNotification();
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);
    const {
        loading, loadingVersions, error, searchMode, searchProgress, searchLogs, allSources, chartSources,
        selectedSourceName, selectedSource, versions, selectedVersion, setSelectedVersion, performSearch,
        handleStopSearch, handleSwitchToManual, handleManualSourceSelect, handleSourceChange,
    } = useChartSources(release.chart, release.chartVersion);
    const [showLogs, setShowLogs] = useState(false);
    const [copyStatus, setCopyStatus] = useState('');

    // Upgrade options
    const [reuseValues, setReuseValues] = useState(true);
    const [resetValues, setResetValues] = useState(false);
    const [force, setForce] = useState(false);
    const [wait, setWait] = useState(false);

    // Folding the editor must never switch the request back to saved values.
    const [editorOpen, setEditorOpen] = useState(false);
    const [applyDraft, setApplyDraft] = useState(false);
    const [showUserValuesOnly, setShowUserValuesOnly] = useState(true);
    const [showPreview, setShowPreview] = useState(false);
    const [drafts, setDrafts] = useState<Record<string, { content: string; format: string }>>({});
    const [failedLoad, setFailedLoad] = useState<{ key: string; message: string }>();
    const key = JSON.stringify([currentContext, release.namespace, release.name, showUserValuesOnly]);
    const draft = drafts[key];
    const valuesFormat = draft?.format ?? 'yaml';
    const valuesContent = draft?.content ?? '';
    const valuesError = failedLoad?.key === key ? failedLoad.message : null;
    const loadingValues = (applyDraft || editorOpen) && !draft && !valuesError;

    // Keep the user-supplied and computed drafts isolated, including undo.
    useEffect(() => {
        if (!loadingValues) return;
        let active = true;
        const read = showUserValuesOnly ? GetHelmReleaseValues : GetHelmReleaseAllValues;
        void read(release.namespace, release.name).then((values: unknown) => {
            if (!active) return;
            const content = yaml.dump(values || {}, { indent: 2, lineWidth: -1, noRefs: true, sortKeys: true });
            setDrafts(previous => ({ ...previous, [key]: { content, format: 'yaml' } }));
        }).catch((cause: unknown) => {
            if (active) setFailedLoad({ key, message: String(cause) });
        });
        return () => { active = false; };
    }, [loadingValues, key, showUserValuesOnly, release.namespace, release.name]);

    const parsedValues = React.useMemo(() => {
        if (!valuesContent.trim()) return {};
        try {
            const parsed = valuesFormat === 'yaml'
                ? yaml.load(valuesContent, { schema: yaml.JSON_SCHEMA })
                : JSON.parse(valuesContent);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
            JSON.stringify(parsed); // Reject circular YAML references before sending to the bridge.
            return parsed;
        } catch {
            return null;
        }
    }, [valuesFormat, valuesContent]);

    const handleFormatChange = (format: string) => {
        if (!draft || !parsedValues || format === valuesFormat) return;
        const content = format === 'yaml'
            ? yaml.dump(parsedValues, { indent: 2, lineWidth: -1, noRefs: true, sortKeys: true })
            : JSON.stringify(parsedValues, null, 2);
        setDrafts(previous => ({ ...previous, [key]: { content, format } }));
    };

    // Review, preview and apply the same request. A pending or invalid draft
    // must never fall back to an upgrade with empty overrides.
    const opts = React.useMemo(() => {
        if (!selectedSource || !selectedVersion || (applyDraft && (!draft || !parsedValues))) return null;
        return {
            repoName: selectedSource.repoName,
            repoUrl: selectedSource.repoUrl,
            chartName: selectedSource.chartName,
            version: selectedVersion,
            values: applyDraft ? parsedValues : {},
            reuseValues: reuseValues && !applyDraft,
            resetValues,
            force,
            wait,
            timeout: 300,
            isOci: selectedSource.isOci || false,
            ociRepository: selectedSource.ociRepository || ''
        };
    }, [selectedSource, selectedVersion, reuseValues, resetValues, force, wait, applyDraft, draft, parsedValues]);

    type Validation = {
        request: NonNullable<typeof opts>;
        errors: Array<{ path: string; message: string }>;
        unavailable?: boolean;
        bypass?: boolean;
    };
    const [checked, setChecked] = useState<Validation>();
    const validation = applyDraft && opts && checked?.request === opts ? checked : undefined;
    const validating = applyDraft && !!opts && !validation;
    const needsReview = !!validation?.unavailable || !!validation?.errors.length;
    const blocked = !opts || validating || (needsReview && !validation?.bypass);

    useEffect(() => {
        if (!applyDraft || !opts) {
            setChecked(undefined);
            return;
        }
        let active = true;
        const timer = setTimeout(async () => {
            try {
                const errors = await HelmValidateValues(opts);
                if (active) setChecked({ request: opts, errors: errors || [] });
            } catch {
                if (active) setChecked({ request: opts, errors: [], unavailable: true });
            }
        }, 800);
        return () => { active = false; clearTimeout(timer); };
    }, [applyDraft, opts]);

    const handleUpgrade = useCallback(() => {
        if (blocked || !opts) return;
        // Keep progress in notifications once the dialog closes.
        onClose();

        // Show in-progress notification
        addNotification({
            type: 'info',
            title: 'Upgrade started',
            message: `Upgrading "${release.name}" to ${selectedVersion}...`,
            duration: 3000
        });

        // Run upgrade asynchronously without blocking
        UpgradeHelmRelease(release.namespace, release.name, opts)
            .then(() => {
                addNotification({
                    type: 'success',
                    title: 'Upgrade complete',
                    message: `"${release.name}" upgraded to ${selectedVersion}`
                });
                onSuccess();
            })
            .catch((err: any) => {
                console.error('Failed to upgrade release:', err);
                addNotification({
                    type: 'error',
                    title: 'Upgrade failed',
                    message: (err as any)?.message || String(err)
                });
            });
    }, [opts, blocked, release, selectedVersion, onClose, onSuccess, addNotification]);

    const isCurrentVersion = selectedVersion === release.chartVersion && !!selectedSource;

    return (
        <>
            <dialog ref={dialog} aria-label={'Upgrade ' + release.name} onCancel={onClose}
                className="workspace-dialog helm-upgrade">
                {/* Header */}
                <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
                    <div className="min-w-0 break-words">
                        <h2 className="text-lg font-semibold">Upgrade {release.name}</h2>
                        <p className="text-sm text-gray-400 mt-1">
                            {currentContext} / {release.namespace} / #{release.revision} · {release.chartVersion} → {selectedVersion || 'Select version'}
                        </p>
                    </div>
                    <button
                        aria-label="Close upgrade"
                        onClick={onClose}
                        className="p-1 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                    >
                        <XMarkIcon className="h-5 w-5" />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-6 space-y-6">
                    {/* Current Release Info */}
                    <div className="p-4 bg-background rounded-md">
                        <div className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-2">Current Version</div>
                        <div className="font-mono text-sm">
                            {release.chart}-{release.chartVersion}
                            {release.appVersion && <span className="text-gray-500 ml-2">(App: {release.appVersion})</span>}
                        </div>
                    </div>

                    {/* Search Mode Toggle & Progress */}
                    {loading && searchMode === 'auto' && (
                        <div className="p-4 bg-background rounded-md space-y-3">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                    <ArrowPathIcon className="h-5 w-5 animate-spin text-primary" />
                                    <span className="text-sm text-gray-300">
                                        Searching: {searchProgress.currentSource || 'Initializing...'}
                                    </span>
                                </div>
                                <button
                                    onClick={handleSwitchToManual}
                                    className="flex items-center gap-1.5 px-3 py-1 text-xs bg-surface hover:bg-white/10 border border-border rounded transition-colors"
                                >
                                    <Cog6ToothIcon className="h-3.5 w-3.5" />
                                    Manual Mode
                                </button>
                            </div>
                            {searchProgress.total > 0 && (
                                <div className="space-y-1">
                                    <div className="flex justify-between text-xs text-gray-500">
                                        <span>Checking sources...</span>
                                        <span>{searchProgress.current} / {searchProgress.total}</span>
                                    </div>
                                    <div className="w-full bg-gray-700 rounded-full h-2">
                                        <div
                                            className="bg-primary h-2 rounded-full transition-all duration-300"
                                            style={{ width: `${(searchProgress.current / searchProgress.total) * 100}%` }}
                                        />
                                    </div>
                                </div>
                            )}
                            {chartSources.length > 0 && (
                                <div className="flex items-center justify-between">
                                    <span className="text-xs text-green-400">
                                        Found {chartSources.length} source(s) so far...
                                    </span>
                                    <button
                                        onClick={handleStopSearch}
                                        className="text-xs text-gray-400 hover:text-white px-2 py-0.5 bg-surface hover:bg-white/10 border border-border rounded transition-colors"
                                    >
                                        Stop
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Manual Mode UI */}
                    {searchMode === 'manual' && !loading && (
                        <div className="p-4 bg-background rounded-md space-y-3">
                            <div className="flex items-center justify-between">
                                <span className="text-sm font-medium text-gray-300">Manual Source Selection</span>
                                <button
                                    onClick={performSearch}
                                    className="flex items-center gap-1.5 px-3 py-1 text-xs bg-primary/20 hover:bg-primary/30 text-primary rounded transition-colors"
                                >
                                    <ArrowPathIcon className="h-3.5 w-3.5" />
                                    Auto Search
                                </button>
                            </div>
                            <div>
                                <label className="block text-xs text-gray-500 mb-1.5">Select a source to check:</label>
                                <SearchSelect
                                    options={allSources}
                                    value={selectedSourceName}
                                    onChange={handleManualSourceSelect}
                                    placeholder="Select source..."
                                    disabled={loadingVersions}
                                    getOptionValue={(source: any) => source.name}
                                    getOptionLabel={(source: any) => `${source.name} (priority: ${source.priority})`}
                                    renderOption={(source, isSelected) => (
                                        <div className="flex-1">
                                            <div className={isSelected ? 'text-primary' : ''}>
                                                {source.name}
                                                {source.isOci && (
                                                    <span className="ml-2 text-xs bg-purple-500/20 text-purple-400 px-1.5 py-0.5 rounded">OCI</span>
                                                )}
                                                {source.isAcr && (
                                                    <span className="ml-1 text-xs bg-blue-500/20 text-blue-400 px-1.5 py-0.5 rounded">ACR</span>
                                                )}
                                                <span className="text-gray-500 ml-2 text-xs">priority: {source.priority}</span>
                                            </div>
                                            <div className="text-xs text-gray-500 truncate">{source.url}</div>
                                        </div>
                                    )}
                                />
                            </div>
                            {loadingVersions && (
                                <div className="flex items-center gap-2 text-sm text-gray-400">
                                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                                    Checking source...
                                </div>
                            )}
                            {selectedSource && !loadingVersions && (
                                <div className="text-xs text-green-400 flex items-center gap-1.5">
                                    <span>✓ Chart found:</span>
                                    <span className="text-gray-400 font-mono">
                                        {selectedSource.isOci
                                            ? `oci://${selectedSource.repoUrl.replace(/^https?:\/\//, '')}/${selectedSource.ociRepository}`
                                            : selectedSource.repoUrl}
                                    </span>
                                </div>
                            )}
                        </div>
                    )}

                    {/* No sources found (after search) */}
                    {!loading && searchMode === 'auto' && chartSources.length === 0 && (
                        <div className="p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-md">
                            <div className="flex items-start gap-3">
                                <ExclamationTriangleIcon className="h-5 w-5 text-yellow-500 shrink-0 mt-0.5" />
                                <div className="flex-1">
                                    <div className="font-medium text-yellow-500">No chart sources found</div>
                                    <p className="text-sm text-gray-400 mt-1">
                                        Could not find chart "{release.chart}" in any configured chart source.
                                    </p>
                                    <button
                                        onClick={handleSwitchToManual}
                                        className="mt-2 text-xs text-primary hover:text-primary/80 underline"
                                    >
                                        Try manual source selection
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Chart sources found - show source dropdown only in auto mode */}
                    {!loading && chartSources.length > 0 && (
                        <>
                            {/* Chart Source Selection - only show in auto mode (manual mode has its own dropdown) */}
                            {searchMode === 'auto' && (
                                <div>
                                    <label className="block text-sm font-medium text-gray-300 mb-2">
                                        Chart Source
                                    </label>
                                    <SearchSelect
                                        options={chartSources}
                                        value={selectedSourceName}
                                        onChange={handleSourceChange}
                                        placeholder="Select chart source..."

                                        getOptionValue={(source: any) => source.repoName}
                                        getOptionLabel={(source: any) => `${source.repoName} (priority: ${source.priority})`}
                                        renderOption={(source, isSelected) => (
                                            <div className="flex-1">
                                                <div className={isSelected ? 'text-primary' : ''}>
                                                    {source.repoName}
                                                    {source.isOci && (
                                                        <span className="ml-2 text-xs bg-purple-500/20 text-purple-400 px-1.5 py-0.5 rounded">OCI</span>
                                                    )}
                                                    <span className="text-gray-500 ml-2 text-xs">priority: {source.priority}</span>
                                                </div>
                                                <div className="text-xs text-gray-500 truncate">
                                                    {source.isOci ? source.ociRepository : source.repoUrl}
                                                </div>
                                            </div>
                                        )}
                                    />
                                    {selectedSource && (
                                        <p className="mt-1 text-xs text-gray-500 font-mono truncate" title={selectedSource.isOci ? `oci://${selectedSource.repoUrl.replace(/^https?:\/\//, '')}/${selectedSource.ociRepository}` : selectedSource.repoUrl}>
                                            {selectedSource.isOci
                                                ? `oci://${selectedSource.repoUrl.replace(/^https?:\/\//, '')}/${selectedSource.ociRepository}`
                                                : selectedSource.repoUrl}
                                        </p>
                                    )}
                                </div>
                            )}

                            {/* Version Selection */}
                            <div>
                                <label className="block text-sm font-medium text-gray-300 mb-2">
                                    Version
                                    {loadingVersions && <ArrowPathIcon className="h-4 w-4 animate-spin inline ml-2" />}
                                </label>
                                <SearchSelect
                                    options={versions}
                                    value={selectedVersion}
                                    onChange={setSelectedVersion}
                                    placeholder="Select version..."
                                    disabled={loadingVersions || versions.length === 0}
                                    getOptionValue={(v: any) => v.version}
                                    getOptionLabel={(v: any) => {
                                        let label = v.version;
                                        if (v.appVersion) label += ` (App: ${v.appVersion})`;
                                        if (v.version === release.chartVersion) label += ' (current)';
                                        if (v.deprecated) label += ' [DEPRECATED]';
                                        return label;
                                    }}
                                    renderOption={(v, isSelected) => (
                                        <div className="flex-1 flex items-center justify-between gap-2">
                                            <div>
                                                <span className={isSelected ? 'text-primary' : ''}>
                                                    {v.version}
                                                </span>
                                                {v.version === release.chartVersion && (
                                                    <span className="ml-2 text-xs bg-primary/20 text-primary px-1.5 py-0.5 rounded">current</span>
                                                )}
                                                {v.deprecated && (
                                                    <span className="ml-2 text-xs bg-yellow-500/20 text-yellow-500 px-1.5 py-0.5 rounded">deprecated</span>
                                                )}
                                            </div>
                                            {v.appVersion && (
                                                <span className="text-xs text-gray-500">App: {v.appVersion}</span>
                                            )}
                                        </div>
                                    )}
                                />
                            </div>

                            {opts && <ValueComparison release={release} opts={opts} editing={applyDraft} />}

                            {/* Upgrade Options */}
                            <div>
                                <div className="text-sm font-medium text-gray-300 mb-3">Options</div>
                                <div className="space-y-3">
                                    <label className={`flex items-start gap-3 ${applyDraft ? 'opacity-50' : ''}`}>
                                        <input
                                            type="checkbox"
                                            checked={reuseValues && !applyDraft}
                                            onChange={(e: any) => {
                                                setReuseValues(e.target.checked);
                                                if (e.target.checked) setResetValues(false);
                                            }}
                                            disabled={applyDraft}
                                            className="mt-1"
                                        />
                                        <div>
                                            <div className="text-sm">Reuse Values</div>
                                            <div className="text-xs text-gray-500">
                                                Keep the current release's values and merge with any new defaults
                                                {applyDraft && <span className="text-yellow-500 ml-1">(draft included)</span>}
                                            </div>
                                        </div>
                                    </label>

                                    <label className="flex items-start gap-3">
                                        <input
                                            type="checkbox"
                                            checked={resetValues}
                                            onChange={(e: any) => {
                                                setResetValues(e.target.checked);
                                                if (e.target.checked) setReuseValues(false);
                                            }}

                                            className="mt-1"
                                        />
                                        <div>
                                            <div className="text-sm">Reset Values</div>
                                            <div className="text-xs text-gray-500">Start with chart defaults{applyDraft ? ' and apply this draft' : ''}</div>
                                        </div>
                                    </label>

                                    <label className="flex items-start gap-3">
                                        <input
                                            type="checkbox"
                                            checked={force}
                                            onChange={(e: any) => setForce(e.target.checked)}

                                            className="mt-1"
                                        />
                                        <div>
                                            <div className="text-sm">Force</div>
                                            <div className="text-xs text-gray-500">Force resource updates through a replacement strategy</div>
                                        </div>
                                    </label>

                                    <label className="flex items-start gap-3">
                                        <input
                                            type="checkbox"
                                            checked={wait}
                                            onChange={(e: any) => setWait(e.target.checked)}

                                            className="mt-1"
                                        />
                                        <div>
                                            <div className="text-sm">Wait</div>
                                            <div className="text-xs text-gray-500">Wait until all resources are ready before marking the release as successful</div>
                                        </div>
                                    </label>
                                </div>
                            </div>

                            {/* Values Editor */}
                            <div className="border border-border rounded-md overflow-hidden">
                                <button
                                    type="button"
                                    aria-expanded={editorOpen}
                                    onClick={() => {
                                        if (!editorOpen && !draft) setApplyDraft(true);
                                        setEditorOpen(!editorOpen);
                                    }}
                                    className="w-full flex items-center justify-between px-4 py-3 bg-background hover:bg-white/5 transition-colors"

                                >
                                    <div className="flex items-center gap-2">
                                        {editorOpen ? (
                                            <ChevronDownIcon className="h-4 w-4 text-gray-400" />
                                        ) : (
                                            <ChevronRightIcon className="h-4 w-4 text-gray-400" />
                                        )}
                                        <span className="text-sm font-medium text-gray-300">Adjust Values</span>
                                    </div>
                                    {(draft || editorOpen || applyDraft) && (
                                        <span className="text-xs text-primary">{applyDraft
                                            ? (showUserValuesOnly ? 'User draft included' : 'Computed draft included')
                                            : 'Using saved options'}</span>
                                    )}
                                </button>

                                {editorOpen && (
                                    <div className="border-t border-border">
                                        <label className="flex items-center gap-2 px-3 py-2 text-sm">
                                            <input type="checkbox" checked={applyDraft}
                                                onChange={event => setApplyDraft(event.target.checked)} />
                                            Use adjusted values in preview and upgrade
                                        </label>
                                        {/* Values Editor Toolbar */}
                                        <div className="flex items-center justify-between px-3 py-2 bg-surface border-b border-border">
                                            <label className="flex items-center gap-2 text-xs text-gray-400">
                                                <input
                                                    type="checkbox"
                                                    checked={showUserValuesOnly}
                                                    onChange={(e: any) => setShowUserValuesOnly(e.target.checked)}
                                                />
                                                User values only
                                            </label>

                                            <div className="flex items-center gap-2">
                                                {/* Format Toggle */}
                                                <div className="flex items-center bg-surface-light rounded p-0.5">
                                                    <button
                                                        type="button"
                                                        disabled={!draft || !parsedValues || !applyDraft} aria-pressed={valuesFormat === 'yaml'}
                                                        onClick={() => handleFormatChange('yaml')}
                                                        className={`px-2 py-0.5 text-xs font-medium rounded transition-colors ${
                                                            valuesFormat === 'yaml'
                                                                ? 'bg-primary text-white'
                                                                : 'text-gray-400 hover:text-white'
                                                        }`}
                                                    >
                                                        YAML
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={!draft || !parsedValues || !applyDraft} aria-pressed={valuesFormat === 'json'}
                                                        onClick={() => handleFormatChange('json')}
                                                        className={`px-2 py-0.5 text-xs font-medium rounded transition-colors ${
                                                            valuesFormat === 'json'
                                                                ? 'bg-primary text-white'
                                                                : 'text-gray-400 hover:text-white'
                                                        }`}
                                                    >
                                                        JSON
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Editor */}
                                        <div className="h-48 bg-background">
                                            {loadingValues ? (
                                                <div className="flex items-center justify-center h-full text-gray-400">
                                                    <ArrowPathIcon className="h-5 w-5 animate-spin mr-2" />
                                                    Loading values...
                                                </div>
                                            ) : valuesError ? (
                                                <div className="flex items-center justify-center h-full text-red-400 text-sm px-4">
                                                    {valuesError}
                                                    <button className="workspace-control ml-2" type="button" onClick={() => setFailedLoad(undefined)}>Retry</button>
                                                </div>
                                            ) : (
                                                <DraftEditor
                                                    key={key}
                                                    height="100%"
                                                    language={valuesFormat}
                                                    value={valuesContent}
                                                    onChange={content => setDrafts(previous => ({
                                                        ...previous, [key]: { content, format: valuesFormat },
                                                    }))}
                                                    theme={currentTheme?.type === 'light' ? 'vs' : 'vs-dark'}
                                                    options={{
                                                        ariaLabel: 'Helm values draft',
                                                        readOnly: !applyDraft,
                                                        minimap: { enabled: false },
                                                        scrollBeyondLastLine: false,
                                                        fontSize: 12,
                                                        lineNumbers: 'on',
                                                        renderLineHighlight: 'line',
                                                        automaticLayout: true,
                                                        wordWrap: 'on',
                                                        folding: true,
                                                        foldingStrategy: 'indentation',
                                                        lineNumbersMinChars: 3,
                                                        glyphMargin: false,
                                                        lineDecorationsWidth: 0
                                                    }}
                                                />
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Warning for same version */}
                            {isCurrentVersion && (
                                <div className="p-3 bg-yellow-500/10 border border-yellow-500/30 rounded-md text-yellow-400 text-sm">
                                    You are upgrading to the same version. This will reinstall the release.
                                </div>
                            )}
                        </>
                    )}

                    {/* Error */}
                    {error && (
                        <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-md text-red-400 text-sm">
                            {error}
                        </div>
                    )}

                    {/* Search Logs */}
                    {searchLogs.length > 0 && (
                        <div className="border border-border rounded-md overflow-hidden">
                            <div className="flex items-center bg-background">
                                <button type="button" aria-expanded={showLogs} onClick={() => setShowLogs(!showLogs)}
                                    className="flex-1 flex items-center gap-2 px-4 py-2 hover:bg-white/5 transition-colors">
                                    {showLogs ? <ChevronDownIcon className="h-4 w-4" /> : <ChevronRightIcon className="h-4 w-4" />}
                                    <DocumentTextIcon className="h-4 w-4" />
                                    <span className="text-sm">Search Log</span>
                                    <span className="text-xs text-gray-500">({searchLogs.length} entries)</span>
                                </button>
                                <span role="status" className="text-xs">{copyStatus}</span>
                                <button type="button" aria-label="Copy search log" className="workspace-control mr-2"
                                    onClick={async () => {
                                        const text = searchLogs.map(l => `[${l.time.toLocaleTimeString()}] ${l.message}`).join('\n');
                                        try {
                                            await navigator.clipboard.writeText(text);
                                            setCopyStatus('Copied');
                                        } catch {
                                            setCopyStatus('Copy unavailable');
                                        }
                                    }}>Copy</button>
                            </div>
                            {showLogs && (
                                <div className="border-t border-border bg-background-dark max-h-40 overflow-y-auto font-mono text-xs">
                                    {searchLogs.map((log, i) => (
                                        <div
                                            key={i}
                                            className={`px-4 py-1 border-b border-border/50 ${
                                                log.type === 'error' ? 'text-red-400' :
                                                log.type === 'success' ? 'text-green-400' :
                                                log.type === 'warn' ? 'text-yellow-400' :
                                                'text-gray-400'
                                            }`}
                                        >
                                            <span className="text-gray-600">[{log.time.toLocaleTimeString()}]</span>{' '}
                                            {log.message}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {needsReview && validation && (
                    <div role="status" className="mx-6 mb-2 p-3 overflow-auto max-h-[22vh] shrink-0 border border-border rounded-md">
                        <div className="flex items-center justify-between gap-2 mb-1">
                            <strong className={validation.unavailable ? 'inspection-warning' : 'inspection-danger'}>
                                {validation.unavailable ? 'Schema validation unavailable' : 'Values validation errors'}
                            </strong>
                            <button type="button" className="workspace-control"
                                onClick={() => setChecked({ ...validation, bypass: !validation.bypass })}>
                                {validation.bypass ? 'Require preflight' : 'Use Helm checks only'}
                            </button>
                        </div>
                        <p className="text-xs">Helm still checks these values during the upgrade.</p>
                        {validation.errors.length > 0 && <ul className="space-y-1 mt-2">
                            {validation.errors.map((err, i) => (
                                <li key={i} className="text-xs break-words">
                                    {err.path && err.path !== '.' && <code className="mr-2">{err.path}</code>}
                                    {err.message}
                                </li>
                            ))}
                        </ul>}
                    </div>
                )}

                {/* Footer */}
                <div className="flex items-center justify-between px-6 py-4 border-t border-border shrink-0">
                    <div>
                        {applyDraft && draft && !parsedValues && <span className="inspection-danger text-xs">Enter a valid values mapping.</span>}
                        {applyDraft && valuesError && <span className="inspection-danger text-xs">Couldn’t load values. Retry in Adjust Values.</span>}
                        {validation?.bypass && <span className="inspection-warning text-xs">Preflight waived for this draft</span>}
                        {validating && (
                            <span className="text-xs text-gray-500 flex items-center gap-1.5">
                                <ArrowPathIcon className="h-3 w-3 animate-spin" />
                                Checking values…
                            </span>
                        )}
                    </div>
                    <div className="flex gap-3">
                        <button
                            type="button"
                            onClick={onClose}

                            className="px-4 py-2 text-sm text-gray-400 hover:text-white hover:bg-white/10 rounded-md transition-colors disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowPreview(true)}
                            disabled={!opts || loading || chartSources.length === 0 || !selectedVersion}
                            className="px-4 py-2 text-sm bg-surface hover:bg-white/10 text-gray-300 border border-border rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                        >
                            <EyeIcon className="h-4 w-4" />
                            Preview
                        </button>
                        <button
                            onClick={handleUpgrade}
                            disabled={blocked || loading || chartSources.length === 0 || !selectedVersion}
                            title={validating ? 'Checking values' : blocked && needsReview ? 'Review the validation results first' : undefined}
                            className="px-4 py-2 text-sm bg-primary hover:bg-primary/80 text-white rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                        >
                            {isCurrentVersion ? 'Reinstall' : 'Upgrade'}
                        </button>
                    </div>
                </div>
            </dialog>

            {/* Preview Dialog */}
            {showPreview && opts && (
                <HelmPreviewDialog
                    release={release}
                    upgradeOpts={opts}
                    onClose={() => setShowPreview(false)}
                />
            )}
        </>
    );
}
