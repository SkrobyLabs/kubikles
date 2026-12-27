import { useMemo, useState, useRef } from 'react';
import Editor from '@monaco-editor/react';
// @ts-ignore - no declaration file for js-yaml
import yaml from 'js-yaml';
import { useNotification } from '~/context';
import {
    SparklesIcon,
    ClipboardDocumentIcon,
    TrashIcon,
} from '@heroicons/react/24/outline';
import { usePluginPages } from './pages';
import { usePluginPermission } from './PluginHost';
import { languageLabels, type TextEditorSpec } from './manifest';

type Draft = { content: string; language: string; storageFailed?: boolean };

// The host supplies the registered ID and the only two keys available to
// the editor. This preserves pre-plugin Scratch Pad drafts in place.
function loadDraft(id: string, languages: TextEditorSpec['languages']): Draft {
    try {
        const stored = localStorage.getItem(`kubikles.${id}.language`);
        return {
            content: localStorage.getItem(`kubikles.${id}.content`) ?? '',
            language: languages.find(language => language === stored) ?? languages[0],
        };
    } catch {
        return { content: '', language: languages[0], storageFailed: true };
    }
}

export default function TextEditor({ id, spec }: { id: string; spec: TextEditorSpec }) {
    const storage = usePluginPermission(id, 'storage.draft');
    const clipboard = usePluginPermission(id, 'clipboard.write');
    const persist = storage && spec.permissions.includes('storage.draft');
    const canCopy = clipboard && spec.permissions.includes('clipboard.write');
    const { label, icon: Icon } = usePluginPages().menu[id];
    const { addNotification } = useNotification();
    const editorRef = useRef<any>(null);
    // Keep temporary text separate even when permission is granted mid-edit.
    const [temporary, setTemporary] = useState<Draft>({ content: '', language: spec.languages[0] });
    const [saved, setSaved] = useState<Draft | null>(null);
    const draft = useMemo(() => persist ? saved ?? loadDraft(id, spec.languages) : temporary,
        [id, spec, persist, saved, temporary]);
    const { content, language } = draft;
    const formattable = language === 'json' || language === 'yaml';

    const update = (field: keyof Draft, value: string) => {
        const next = { ...draft, [field]: value };
        if (!persist) {
            setTemporary(next);
            return;
        }
        try {
            localStorage.setItem(`kubikles.${id}.${field}`, value);
        } catch {
            next.storageFailed = true;
        }
        setSaved(next);
    };

    const handleFormat = () => {
        if (!content.trim()) return;
        try {
            let formatted = content;
            if (language === 'json') {
                formatted = JSON.stringify(JSON.parse(content), null, 2);
            } else if (language === 'yaml') {
                formatted = yaml.dump(yaml.load(content), { indent: 2, lineWidth: -1 });
            }
            update('content', formatted);
        } catch (err) {
            addNotification({
                type: 'error',
                title: `Invalid ${language.toUpperCase()}`,
                message: err instanceof Error ? err.message : String(err),
            });
        }
    };

    const handleCopy = async () => {
        if (!canCopy) return;
        try {
            await navigator.clipboard.writeText(content);
            addNotification({ type: 'success', title: 'Copied to clipboard', message: '' });
        } catch (err) {
            addNotification({ type: 'error', title: 'Copy failed', message: String(err) });
        }
    };

    const handleClear = () => {
        update('content', '');
        editorRef.current?.focus();
    };

    return (
        <div className="h-full flex flex-col bg-background text-text">
            {/* Header (draggable window region; buttons opt out via global no-drag CSS) */}
            <div className="flex-shrink-0 border-b border-border px-4 h-14 flex items-center justify-between gap-4 titlebar-drag">
                <h2 className="text-lg font-semibold flex items-center gap-2 shrink-0">
                    <Icon className="h-5 w-5 text-amber-400" />
                    {label}
                    {draft.storageFailed && <span role="alert" className="text-xs font-normal text-amber-400">Could not access local storage</span>}
                    {!persist && <span className="text-xs font-normal text-amber-400">Temporary · cleared when you leave</span>}
                </h2>
                <div className="flex items-center gap-2">
                    <select
                        value={language}
                        onChange={(e) => update('language', e.target.value)}
                        className="bg-surface border border-border rounded px-2 py-1 text-sm text-text focus:outline-none focus:border-primary"
                        title="Syntax highlighting"
                    >
                        {spec.languages.map(l => (
                            <option key={l} value={l}>{languageLabels[l]}</option>
                        ))}
                    </select>
                    <button
                        onClick={handleFormat}
                        disabled={!formattable}
                        className="flex items-center gap-1.5 px-2.5 py-1 text-sm rounded border border-border hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                        title={formattable ? `Pretty-print ${language.toUpperCase()}` : 'Formatting available for JSON and YAML'}
                    >
                        <SparklesIcon className="h-4 w-4" />
                        Format
                    </button>
                    <button
                        onClick={handleCopy}
                        disabled={!canCopy}
                        className="disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5 px-2.5 py-1 text-sm rounded border border-border hover:bg-white/10 transition-colors"
                        title={canCopy ? 'Copy all to clipboard' : 'Copy is disabled in Settings → Plugins'}
                    >
                        <ClipboardDocumentIcon className="h-4 w-4" />
                        Copy
                    </button>
                    <button
                        onClick={handleClear}
                        className="flex items-center gap-1.5 px-2.5 py-1 text-sm rounded border border-border hover:bg-white/10 transition-colors"
                        title="Clear editor"
                    >
                        <TrashIcon className="h-4 w-4" />
                        Clear
                    </button>
                </div>
            </div>

            {/* Editor */}
            <div className="flex-1 min-h-0">
                <Editor
                    key={persist ? 'saved' : 'temporary'}
                    height="100%"
                    language={language}
                    value={content}
                    onChange={(value) => update('content', value || '')}
                    onMount={(editor) => { editorRef.current = editor; }}
                    theme="vs-dark"
                    options={{
                        automaticLayout: true,
                        wordWrap: 'on',
                        minimap: { enabled: false },
                        scrollBeyondLastLine: false,
                        scrollbar: { vertical: 'auto', horizontal: 'auto' },
                    }}
                />
            </div>
        </div>
    );
}
