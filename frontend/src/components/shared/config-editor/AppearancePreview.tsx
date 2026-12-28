import { useState } from 'react';
import { useConfig, useTheme } from '~/context';
import AggregateResourceBar from '../AggregateResourceBar';
import { formatBytes, formatCpu } from '~/utils/formatting';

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
        <h4>CPU and memory</h4>
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2" role="group" aria-label="Sample resource usage">
            <span>CPU</span>
            <AggregateResourceBar type="cpu" label="CPU" formatValue={formatCpu} capacityLabel="Node allocatable"
                usageValue={721} reservedValue={3100} committedValue={3270} capacityValue={3800}
                usagePercent={19} displayPercent={19} reservedPercent={82} committedPercent={86} />
            <span>Memory</span>
            <AggregateResourceBar type="memory" label="Memory" formatValue={formatBytes} capacityLabel="Node allocatable"
                usageValue={2_540_000_000} reservedValue={2_812_500_000} committedValue={3_000_000_000} capacityValue={3_750_000_000}
                usagePercent={68} displayPercent={68} reservedPercent={75} committedPercent={80} />
        </div>
        <h4>Terminal preview</h4>
        <pre className="preference-terminal"><span>$</span> echo ready{'\n'}ready{'\n'}<span>$ ▌</span></pre>
        <button type="button" className="inspection-link" onClick={editMenu}>Edit sidebar</button>
    </aside>;
}
