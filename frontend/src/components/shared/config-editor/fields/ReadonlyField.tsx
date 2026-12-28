import { useEffect, useState } from 'react';
import { ClipboardDocumentIcon, FolderOpenIcon } from '@heroicons/react/24/outline';

interface Props {
    label: string;
    description: string;
    value?: string | null;
    showCopy?: boolean;
    showOpenFolder?: boolean;
    onOpenFolder?: () => Promise<void>;
}

export default function ReadonlyField({ label, description, value, showCopy = true, showOpenFolder = false, onOpenFolder }: Props) {
    const [status, setStatus] = useState('');
    useEffect(() => {
        if (!status) return;
        const handle = setTimeout(() => setStatus(''), 2800);
        return () => clearTimeout(handle);
    }, [status]);
    return <div className="preference-location" role="group" aria-label={label}>
        <strong>{label}</strong>
        <p>{description}</p>
        <code>{value || (value === undefined ? 'Reading location…' : 'Unavailable')}</code>
        {value && <div className="inspection-line">
            {showOpenFolder && onOpenFolder && <button className="workspace-control" onClick={async () => {
                try { await onOpenFolder(); }
                catch { setStatus('Could not open the folder'); }
            }}><FolderOpenIcon/>Open folder</button>}
            {showCopy && <button className="workspace-control" onClick={async () => {
                try {
                    await navigator.clipboard.writeText(value.includes(' ') ? `"${value}"` : value);
                    setStatus('Path copied');
                } catch { setStatus('Clipboard unavailable. Select the path to copy it.'); }
            }}><ClipboardDocumentIcon/>Copy path</button>}
            <span role="status">{status}</span>
        </div>}
    </div>;
}
