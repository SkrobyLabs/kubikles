import { useEffect, useRef } from 'react';
import type { PreferenceSource } from './usePreferences';
import { displaySetting } from './preferences';

interface Props {
    source: PreferenceSource;
    close: () => void;
}

export default function SettingsReset({ source, close }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const { changes, reset } = source;
    useEffect(() => {
        const node = dialog.current!;
        node.showModal();
        return () => node.close();
    }, []);
    return <dialog className="workspace-dialog preference-reset-dialog" ref={dialog} data-escape-scope
        aria-label="Reset to defaults" onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}>
        <header><h2>Reset to defaults</h2></header>
        <div className="p-4 overflow-auto">
            {!changes.length ? <p>All settings are already at their defaults.</p> : <>
                <p className="mb-3">Review {changes.length} changes. Installed plugins, saved credentials and disabled plugin settings stay as they are.</p>
                <div className="inspection-table"><table><thead><tr><th>Setting</th><th>Current</th><th>Default</th></tr></thead>
                    <tbody>{changes.map(row => <tr key={row.path}>
                        <td className="wrap">{row.field.label || row.path}<small>{row.path}</small></td>
                        <td className="wrap">{displaySetting(row.path, row.value)}</td>
                        <td className="wrap">{displaySetting(row.path, row.initial)}</td>
                    </tr>)}</tbody>
                </table></div>
            </>}
        </div>
        <footer><button onClick={close}>{changes.length ? 'Cancel' : 'Close'}</button>
            {!!changes.length && <button className="inspection-danger" onClick={() => { reset(); close(); }}>Reset all settings</button>}
        </footer>
    </dialog>;
}
