import { useEffect, useMemo, useRef, useState } from 'react';
import { SaveDebugLogs } from 'wailsjs/go/app/App';
import { debugExport } from '~/utils/debugEntry';
import type { DebugLogEntry } from '~/context';

interface Props {
    matching: DebugLogEntry[];
    buffer: DebugLogEntry[];
    close: () => void;
}

export default function DebugExport({ matching, buffer, close }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [all, setAll] = useState(false);
    const [raw, setRaw] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState('');
    const selected = all ? buffer : matching;
    const preview = useMemo(() => debugExport(selected, raw), [selected, raw]);
    const oldest = selected[selected.length - 1]?.timestamp;
    const newest = selected[0]?.timestamp;

    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);

    const write = async (copy: boolean) => {
        setBusy(true);
        setResult('');
        try {
            if (copy) {
                await navigator.clipboard.writeText(preview.json);
                setResult('Copied JSON');
            } else {
                const saved = await SaveDebugLogs(preview.json, `kubikles-debug-${newest.slice(0, 10)}.json`);
                setResult(saved ? 'Saved JSON' : 'Save canceled');
            }
        } catch {
            setResult(copy ? 'Clipboard unavailable. Select the preview to copy.' : 'Unable to save. Choose another file or copy the preview.');
        } finally {
            setBusy(false);
        }
    };

    return <dialog ref={dialog} className="workspace-dialog debug-export" aria-label="Review debug export"
        onCancel={event => { event.preventDefault(); close(); }}>
        <header><h2>Review debug export</h2><button onClick={close}>Close</button></header>
        <div className="debug-preview">
            <div className="inspection-line">
                <select className="workspace-control" disabled={busy} value={all ? 'buffer' : 'matching'} aria-label="Export scope"
                    onChange={e => { setAll(e.target.value === 'buffer'); setRaw(false); setResult(''); }}>
                    <option value="matching" disabled={!matching.length}>Matching snapshot ({matching.length})</option>
                    <option value="buffer" disabled={!buffer.length}>Entire current buffer ({buffer.length})</option>
                </select>
                <span>Frozen when opened · Newest first</span>
            </div>
            <p>{selected.length ? `${oldest} – ${newest}` : 'Nothing matches the current filters.'}</p>
            <p className="inspection-message warning">{raw
                ? 'Unmasked export may include credentials and application data.'
                : `Masked ${preview.changed} of ${selected.length} entries. Automatic masking can miss sensitive values. Review before sharing.`}</p>
            <label><input type="checkbox" checked={raw} disabled={busy}
                onChange={e => { setRaw(e.target.checked); setResult(''); }} /> Include unmasked data</label>
            <textarea aria-label="Exact JSON preview" spellCheck={false} readOnly key={String(raw) + String(all)} value={preview.json} />
        </div>
        <footer>
            <span role="status">{result}</span>
            <button disabled={busy || !selected.length} onClick={() => void write(true)}>Copy JSON</button>
            <button className="primary" disabled={busy || !selected.length} onClick={() => void write(false)}>Save JSON</button>
        </footer>
    </dialog>;
}
