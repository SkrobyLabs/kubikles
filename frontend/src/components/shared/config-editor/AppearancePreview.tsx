import { useState } from 'react';
import { useConfig, useTheme } from '~/context';

const rows = [
    ['api-6cf', 'Ready', 'inspection-good'],
    ['worker-4f5', 'Failed', 'inspection-danger'],
    ['sync-0', 'Unknown', ''],
    ['billing-1', 'Access denied', 'inspection-warning'],
] as const;

export default function AppearancePreview({ zoom, editMenu }: { zoom: number; editMenu: () => void }) {
    const { config: { ui } } = useConfig();
    const { currentTheme } = useTheme();
    const [focus, select] = useState(0);
    return <aside className="preference-preview">
        <h4>Appearance preview</h4>
        <p>{currentTheme?.name || 'Current theme'} · {Math.round(zoom * 100)}% · {ui.compactRows ? 'Compact' : 'Standard'}</p>
        <div className="preference-sample-table" data-compact={ui.compactRows} role="group" aria-label="Sample pods">
            <div><span>Pod</span><span>Status</span></div>
            {rows.map(([name, state, color], index) =>
                <button key={name} aria-pressed={focus === index} onClick={() => select(index)}>
                    <span>{name}</span><span className={color}>{state}</span>
                </button>)}
        </div>
        <h4>Terminal preview</h4>
        <pre className="preference-terminal"><span>$</span> echo ready{'\n'}ready{'\n'}<span>$ ▌</span></pre>
        <button type="button" className="inspection-link" onClick={editMenu}>Edit sidebar</button>
    </aside>;
}
