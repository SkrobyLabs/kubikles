import { useEffect, useState } from 'react';
import { GetAPIKeyStatus, SetAPIKey, ClearAPIKey } from '~/lib/wailsjs-adapter/go/app/App';

interface Props {
    vendor: string;
    label: string;
    description?: string;
    placeholder?: string;
    onStatusChange?: () => void;
}

export default function ApiKeyField({ vendor, label, description, placeholder, onStatusChange }: Props) {
    const [status, show] = useState('');
    const [input, change] = useState('');
    const [action, choose] = useState<'edit' | 'remove'>();
    const [busy, pending] = useState(false);
    const [problem, warn] = useState('');
    const [revision, refresh] = useState(0);
    useEffect(() => {
        let current = true;
        show('');
        GetAPIKeyStatus(vendor).then((value: string) => { if (current) show(value || 'not_set'); })
            .catch(() => { if (current) show('error'); });
        return () => { current = false; };
    }, [vendor, revision]);

    function cancel() {
        choose(undefined);
        change('');
        warn('');
    }
    async function commit() {
        if (busy || !action || (action === 'edit' && !input.trim())) return;
        pending(true);
        try {
            if (action === 'edit') await SetAPIKey(vendor, input.trim());
            else await ClearAPIKey(vendor);
            cancel();
            refresh(n => n + 1);
            onStatusChange?.();
        } catch {
            warn('Could not update the saved key. Check local credential storage and try again.');
        } finally { pending(false); }
    }
    return <div className="provider-key">
        <strong>{label}</strong>
        <p>{description}</p>
        <div className="inspection-line" data-escape-scope={action ? true : undefined}
            onKeyDown={e => {
                if (action && e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!busy) cancel();
                }
            }}>
            {!status ? <span>Checking credentials…</span> :
                status === 'env' ? <span>Environment variable · managed externally</span> :
                status === 'error' ? <>
                    <span role="alert">Credential status unavailable</span>
                    <button className="inspection-link" onClick={() => refresh(n => n + 1)}>Retry</button>
                </> : action ? <>
                    {action === 'edit' ?
                        <input data-form-type="other" className="workspace-filter" type="password" autoFocus autoComplete="new-password"
                            aria-label={label} spellCheck={false} value={input} placeholder={placeholder} disabled={busy}
                            onChange={e => change(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void commit(); } }}/> :
                        <span>Remove this saved key from this desktop?</span>}
                    <button className="workspace-control" disabled={busy} onClick={cancel}>Cancel</button>
                    <button className="workspace-control" disabled={busy || (action === 'edit' && !input.trim())} onClick={commit}>
                        {action === 'remove' ? 'Confirm removal' : 'Save key'}
                    </button>
                </> : <>
                    <span>{status === 'configured' ? 'Saved on this desktop' : 'No key saved'}</span>
                    <button className="inspection-link" onClick={() => choose('edit')}>{status === 'configured' ? 'Replace key' : 'Set key'}</button>
                    {status === 'configured' && <button className="inspection-link" onClick={() => choose('remove')}>Clear key</button>}
                </>}
        </div>
        {problem && <p role="alert">{problem}</p>}
    </div>;
}
