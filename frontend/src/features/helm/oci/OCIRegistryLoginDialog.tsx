import React, { useState } from 'react';
import { LoginOCIRegistry, LoginACRWithAzureCLI, PreviewOCIRepository } from 'wailsjs/go/app/App';
import { useNotification } from '~/context';
import { ociBasicLoginSchema } from '~/lib/validation';

type Props = { host: string; path: string; onClose: () => void; onSuccess: () => void };

// The enclosing source dialog keys this form by host, so changing registries
// discards the account, password, sample and previous verification.
export default function OCIRegistryLoginDialog({ host, path, onClose, onSuccess }: Props) {
    const { addNotification } = useNotification();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [save, setSave] = useState(true);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ path: string; text: string; error: boolean }>();
    const account = username.trim();
    const validLogin = ociBasicLoginSchema.safeParse({ registry: host, username: account, password }).success;
    const isACR = host.endsWith('.azurecr.io');
    const submit = async (action: 'azure' | 'login' | 'test') => {
        setResult(undefined);
        setBusy(true);
        try {
            if (action === 'test') {
                const preview = await PreviewOCIRepository(host, path, account, password);
                const tags = preview.charts?.[path] || [];
                setResult({ path, text: `${host}/${path} · ${tags.length ? 'Readable tags · ' + tags.join(', ') : 'Readable, no tags returned'}. No login saved.`, error: false });
                return;
            }
            if (action === 'azure') await LoginACRWithAzureCLI(host);
            else await LoginOCIRegistry(host, account, password);
            setPassword('');
            addNotification({ type: 'success', title: 'Logged in', message: host });
            onSuccess();
        } catch {
            setResult({ path, error: true, text: action === 'test'
                ? 'Cannot list repository tags. Verify the host, path and read access.'
                : 'Sign-in failed. Check the host, account and Helm configuration.' });
        } finally {
            setBusy(false);
        }
    };
    const testable = !!host && !!path && ((!account && !password) || validLogin);
    return <form onSubmit={e => { e.preventDefault(); if (!busy && (save ? validLogin : testable)) void submit(save ? 'login' : 'test'); }}>
        <p className="inspection-message">Registry · {host || 'Enter a host'}{path && ' / ' + path}</p>
        <fieldset disabled={busy}>
            <label>Account
                <input className="data-field" value={username} autoComplete="off" placeholder="Username" spellCheck={false}
                    onChange={e => { setUsername(e.target.value); setResult(undefined); }} />
            </label>
            <label>Password or token
                <input type="password" className="data-field" value={password} autoComplete="off"
                    onChange={e => { setPassword(e.target.value); setResult(undefined); }} />
            </label>
            <label>Credential storage
                <select className="data-field" value={save ? 'helm' : 'test'} onChange={e => setSave(e.target.value === 'helm')}>
                    <option value="helm">Save login with Helm</option>
                    <option value="test">Test only · do not save</option>
                </select>
            </label>
            <p className="inspection-message">{path
                ? 'Test access lists up to ten tags in this repository without saving credentials.'
                : 'Include the repository path in the address to test tag access.'}</p>
            {isACR && save && <button type="button" className="workspace-control" onClick={() => submit('azure')}>Sign in with Azure CLI</button>}
        </fieldset>
        {result?.path === path && <p role="status" className={'inspection-message ' + (result.error ? 'warning' : '')}>{result.text}</p>}
        <footer>
            <button type="button" className="workspace-control" onClick={onClose}>Cancel</button>
            <button type="button" className="workspace-control" disabled={!testable || busy} onClick={() => submit('test')}>Test access</button>
            {save && <button type="submit" className="workspace-control primary" disabled={busy || !validLogin}>Save login</button>}
        </footer>
    </form>;
}
