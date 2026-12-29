import { useEffect, useState } from 'react';
import { useConfig, useContextTabs, useK8s, useUI } from '~/context';
import { GetVersionInfo } from 'wailsjs/go/app/App';
import { inspectorPins, startupTabs } from '~/utils/startup';
import { formatBuildVersion, type BuildVersion } from '~/utils/formatting';
import { viewLabel } from '~/lib/links/kinds';

export default function AppPreview() {
    const { config } = useConfig();
    const { allTabs, windowContext } = useContextTabs();
    const { contexts, currentContext } = useK8s();
    const { activeView, bottomTabs } = useUI();
    const [version, setVersion] = useState('Reading version…');
    useEffect(() => {
        let disposed = false;
        GetVersionInfo().then((result: BuildVersion) => {
            if (!disposed) setVersion(formatBuildVersion(result));
        }).catch(() => { if (!disposed) setVersion('Version unavailable'); });
        return () => { disposed = true; };
    }, []);

    const startup = config.app.startup;
    const choices = startupTabs(startup === 'tabs' ? allTabs : [], contexts, currentContext, activeView);
    const pins = inspectorPins(bottomTabs, contexts);
    return <aside className="preference-preview">
        <h4>On next launch</h4>
        {windowContext ? <p>The main window controls which context tabs and pinned inspectors reopen.</p> : <>
            {startup === 'pick' ? <p>Choose one of {contexts.length} contexts before loading resources.</p> :
                <>{choices.map(item => <div className="preference-example" key={item.context}>
                    <strong>{item.context}</strong><span>{viewLabel(item.view)}</span>
                    <small>{item.context === currentContext ? 'Active' : 'On selection'}</small>
                </div>)}
                <p>{choices.length ? 'Only the active context loads resources. Missing contexts are skipped.' : 'No context selected yet.'}</p></>}
            <h4>Pinned inspectors</h4>
            {config.app.restorePins && pins.length
                ? pins.map(pin => <p key={JSON.stringify(pin)}>{pin.context} · {pin.kind} · {pin.namespace && pin.namespace + '/'}{pin.name}</p>)
                : <p>{config.app.restorePins ? 'No restorable resource pins.' : 'Resource pins stay in this session.'}</p>}
        </>}
        <h4>Kubikles</h4><code>{version}</code>
    </aside>;
}
