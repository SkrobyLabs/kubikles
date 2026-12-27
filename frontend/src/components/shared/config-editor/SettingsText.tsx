import { useEffect, useMemo, useState } from 'react';
import Editor, { type Monaco } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { useTheme } from '~/context';
import SettingsHeader, { type Navigate } from './SettingsHeader';
import { settingsCompletion, type Location, type DraftCheck, type TextMode } from './settingsDraft';
import { displaySetting } from './preferences';
import type { PreferenceSource } from './usePreferences';
import { hasControl } from './AllSettings';

interface Props {
    mode: TextMode;
    navigate: Navigate;
    source: PreferenceSource;
    content: string;
    path?: string;
    dirty: boolean;
    conflict: boolean;
    check: DraftCheck;
    edit: (text: string) => void;
    save: () => void;
}

type Handle = { instance: editor.IStandaloneCodeEditor; monaco: Monaco };
const uri = 'file:///kubikles/preferences.json';

function reveal(instance: Handle['instance'], where?: Location) {
    if (!where || !instance.getModel()) return;
    instance.setPosition({ lineNumber: where.line, column: where.column });
    instance.revealLineInCenter(where.line);
    instance.focus();
}

export default function SettingsText({ mode, navigate, source, content, path, dirty, conflict, check, edit, save }: Props) {
    const { currentTheme } = useTheme();
    const [handle, mounted] = useState<Handle>();
    const [line, current] = useState(1);
    const { errors, locations, changes } = check;
    const schema = useMemo(() => settingsCompletion(source.rows), [source.rows]);
    const selected = source.rows.find(row => locations.get(row.path)?.line === line);
    useEffect(() => {
        if (!handle) return;
        const { instance, monaco } = handle;
        const subscription = instance.onDidChangeCursorPosition(e => current(e.position.lineNumber));
        const defaults = monaco.languages.json.jsonDefaults;
        const original = defaults.diagnosticsOptions;
        if (mode === 'json') defaults.setDiagnosticsOptions({
            ...original, validate: true, schemas: [
                ...(original.schemas ?? []),
                { uri: 'kubikles://preferences/schema', fileMatch: [uri], schema },
            ],
        });
        return () => {
            subscription.dispose();
            if (mode === 'json') defaults.setDiagnosticsOptions(original);
        };
    }, [mode, handle, schema]);
    useEffect(() => {
        if (!handle || !path) return;
        reveal(handle.instance, locations.get(path));
    }, [handle, path]);
    useEffect(() => {
        if (!handle) return;
        const { instance, monaco } = handle;
        const model = instance.getModel();
        if (!model) return;
        monaco.editor.setModelMarkers(model, 'preferences', errors.map(err => ({
            startLineNumber: err.line, endLineNumber: err.line, startColumn: err.column,
            endColumn: Math.min(err.column + err.length, model.getLineMaxColumn(err.line) + 1),
            severity: monaco.MarkerSeverity.Error, message: err.message,
        })));
        const marks = instance.createDecorationsCollection(errors.map(err => ({
            range: new monaco.Range(err.line, 1, err.line, 1),
            options: { glyphMarginClassName: 'preference-error-glyph', glyphMarginHoverMessage: { value: err.message } },
        })));
        return () => { if (!model.isDisposed()) marks.clear(); };
    }, [handle, errors]);

    const invalid = errors.length > 0 || conflict;
    return <div className="settings-workspace">
        <SettingsHeader mode={mode} navigate={navigate}>
            <span className="settings-state" role="status">{dirty ? 'Unsaved draft' : 'Last saved'}</span>
        </SettingsHeader>
        <div className="settings-draft">
            <div className="settings-code">
                <div className="settings-scope">
                    <strong>{mode === 'json' ? 'JSON' : 'Flat'}</strong>
                    <span>{mode === 'json' ? 'Use Ctrl + Space for suggestions.' : 'One path = value per line. Use # for comments and JSON for arrays.'}</span>
                    {selected && hasControl(selected) && <button className="inspection-link"
                        onClick={() => navigate('ui', selected.path)}>Open {selected.field.label || selected.path}</button>}
                </div>
                <div className="min-h-0 flex-1">
                    <Editor path={mode === 'json' ? uri : 'file:///kubikles/preferences.ini'}
                        language={mode === 'json' ? 'json' : 'ini'} theme={currentTheme?.type === 'light' ? 'vs' : 'vs-dark'}
                        value={content} onChange={value => edit(value ?? '')}
                        onMount={(instance, monaco) => mounted({ instance, monaco })}
                        options={{
                            ariaLabel: 'Settings draft', minimap: { enabled: false }, lineNumbers: 'on',
                            folding: true, glyphMargin: true, automaticLayout: true, scrollBeyondLastLine: false,
                            fontSize: 13, tabSize: 2, wordWrap: 'on', padding: { top: 12, bottom: 12 },
                            renderValidationDecorations: 'on', fixedOverflowWidgets: true,
                        }}/>
                </div>
            </div>
            <aside className="settings-compare" aria-label="Review changes">
                <h3>{errors.length ? `${errors.length} validation ${errors.length === 1 ? 'error' : 'errors'}` :
                    `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`}</h3>
                {conflict && <p role="alert">Settings changed while editing. Copy your edits, then discard this draft to reload the latest values.</p>}
                {errors.length > 0 ? <div role="alert">{errors.map((error, i) =>
                    <button className="settings-error" key={i} onClick={() => handle && reveal(handle.instance, error)}>
                        <b>Line {error.line}, column {error.column}</b>
                        {error.path && <code>{error.path}</code>}
                        {error.message}
                    </button>)}</div> : <>
                    <p>Compare the last saved values with this draft. Removing a setting restores its default.</p>
                    {!changes.length && <p>No values have changed.</p>}
                    {changes.map(row => <div key={row.path} className="settings-delta">
                        <button className="inspection-link" onClick={() => handle && reveal(handle.instance, locations.get(row.path))}
                            disabled={!locations.has(row.path)}>{row.path}</button>
                        <dl>
                            <dt>Saved</dt><dd>{displaySetting(row.path, row.value)}</dd>
                            <dt>Draft</dt><dd>{displaySetting(row.path, row.next)}</dd>
                        </dl>
                        {hasControl(row) && <button className="inspection-link" onClick={() => navigate('ui', row.path)}>Open in Visual</button>}
                    </div>)}
                </>}
            </aside>
        </div>
        <div className="settings-foot">
            <span>{invalid ? 'Resolve the highlighted errors before saving.' : '⌘/Ctrl S to save. Comments are omitted from saved settings.'}</span>
            <div className="flex gap-2">
                <button className="workspace-control" disabled={!dirty} onClick={() => navigate('discard')}>Discard</button>
                <button className="workspace-control primary" disabled={!dirty || invalid} onClick={save}>Save settings</button>
            </div>
        </div>
    </div>;
}
