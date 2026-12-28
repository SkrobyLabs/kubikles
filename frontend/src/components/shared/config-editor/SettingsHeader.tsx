import type { ReactNode } from 'react';
import { ArrowPathIcon, XMarkIcon } from '@heroicons/react/24/outline';
import type { TextMode } from './settingsDraft';

export type SettingsMode = 'ui' | 'all' | TextMode;
export type Destination = SettingsMode | 'close' | 'reset' | 'discard';
export type Navigate = (target: Destination, path?: string) => void;
const labels: Record<SettingsMode, string> = { ui: 'Visual', all: 'All settings', flat: 'Flat', json: 'JSON' };

export default function SettingsHeader({ mode, navigate, children }: {
    mode: SettingsMode;
    navigate: Navigate;
    children?: ReactNode;
}) {
    return <div className="settings-head">
        <h2>Settings</h2>
        {children}
        <div className="workspace-segment" aria-label="Settings view" role="group">
            {(Object.keys(labels) as SettingsMode[]).map(key =>
                <button key={key} aria-pressed={key === mode} onClick={() => navigate(key)}>{labels[key]}</button>)}
        </div>
        <button className="workspace-control" onClick={() => navigate('reset')}><ArrowPathIcon/><span>Reset</span></button>
        <button className="workspace-control" aria-label="Close Settings" onClick={() => navigate('close')}><XMarkIcon/></button>
    </div>;
}
