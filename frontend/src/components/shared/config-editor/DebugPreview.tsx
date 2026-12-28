import { useEffect, useState } from 'react';
import { useConfig, useDebug } from '~/context';
import { useDebugLogs } from '~/hooks/useDebugLogs';
import { diagnosticText } from '~/utils/diagnosticText';
import { logsToDebugString } from '../log-viewer/logUtils';

const sample = [
    { source: 'initial', content: 'Started worker' }, { source: 'stream', content: 'Ready' },
    { source: 'before', content: 'Loaded configuration' }, { source: 'after', content: 'Accepted request' },
];

export default function DebugPreview() {
    const { config, closeConfigEditor } = useConfig();
    const { isDebugMode, captureUntil, startTimedCapture, disableDebugMode, captureError } = useDebug();
    const { toggleDebug } = useDebugLogs();
    const [duration, setDuration] = useState('15');
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (!captureUntil) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 15000);
        return () => clearInterval(timer);
    }, [captureUntil]);
    return <aside className="preference-preview">
        <h4>Application diagnostics</h4>
        <p role="status">{captureUntil ? `Verbose until ${new Date(captureUntil).toLocaleTimeString()} · ${Math.max(0, Math.ceil((captureUntil - now) / 60000))} min left` :
            isDebugMode ? 'Verbose until stopped manually' : 'Normal · Capture off'}</p>
        {captureError && <p className="inspection-warning">Could not confirm backend capture state.</p>}
        <div className="inspection-line mt-2">
            <select aria-label="Capture duration" className="workspace-control" value={duration} onChange={e => setDuration(e.target.value)}>
                <option value="15">15 minutes</option><option value="30">30 minutes</option><option value="60">1 hour</option>
            </select>
            <button className="workspace-control" onClick={() => startTimedCapture(Number(duration))}>
                {isDebugMode ? 'Set stop time' : 'Start timed capture'}
            </button>
            {isDebugMode && <button className="workspace-control" onClick={disableDebugMode}>Stop now</button>}
        </div>
        <p>Verbose logging can include resource metadata. The viewer retains up to 1,000 events in this window. Capture duration is independent of saved preferences.</p>
        <button className="inspection-link" onClick={() => { closeConfigEditor(); toggleDebug(); }}>
            {isDebugMode ? 'Open debug logs' : 'Enable persistent capture and open logs'}
        </button>
        <h4>Sample masked export</h4>
        <pre>{diagnosticText('watcher · Request failed\nAuthorization: Bearer demo-value')}</pre>
        <h4>Container log download</h4>
        <pre>{config.debug.showLogSourceMarkers ? logsToDebugString(sample) : 'Source markers off'}</pre>
        <p>Markers identify the initial read, streaming updates and older or newer pages. Standard downloads are unchanged.</p>
    </aside>;
}
