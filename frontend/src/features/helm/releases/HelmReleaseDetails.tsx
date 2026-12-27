import './helm.css';
import { usePluginPermission } from '~/plugins/PluginHost';
import React, { useState, useMemo } from 'react';
import { LockClosedIcon, ArrowUturnLeftIcon, ArrowPathIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import HelmReleaseInfoTab from './HelmReleaseInfoTab';
import HelmReleaseHistoryTab from './HelmReleaseHistoryTab';
import HelmReleaseValuesTab from './HelmReleaseValuesTab';
import HelmReleaseEventsTab from './HelmReleaseEventsTab';
import { useHelmReleaseActions } from './useHelmReleaseActions';

const TAB_BASIC = 'basic';
const TAB_HISTORY = 'history';
const TAB_VALUES = 'values';
const TAB_EVENTS = 'events';

export default function HelmReleaseDetails({ release, tabContext = '', initialTab = TAB_BASIC }: any) {
    const canWrite = usePluginPermission('helm', 'helm.releases.write');
    const { currentContext } = useK8s();
    const { handleUninstall } = useHelmReleaseActions();
    const [refreshing, setRefreshing] = useState(false);
    const [localRefreshKey, setLocalRefreshKey] = useState(0);

    const handleRefresh = () => {
        setRefreshing(true);
        setLocalRefreshKey(k => k + 1);
        // Brief delay to show the animation
        setTimeout(() => setRefreshing(false), 500);
    };
    const [activeTab, setActiveTab] = useState(initialTab);
    React.useEffect(() => setActiveTab(initialTab), [initialTab]);

    // Check if this tab is stale (opened in a different context)
    const isStale = tabContext && tabContext !== currentContext;

    const tabs = useMemo(() => [
        { id: TAB_BASIC, label: 'Overview' },
        { id: TAB_HISTORY, label: 'History' },
        { id: TAB_VALUES, label: 'Values' },
        { id: TAB_EVENTS, label: 'Events' },
    ], []);

    const renderTabContent = () => {
        switch (activeTab) {
            case TAB_BASIC:
                return <HelmReleaseInfoTab release={release} isStale={isStale} refresh={localRefreshKey} />;
            case TAB_HISTORY:
                return <HelmReleaseHistoryTab release={release} isStale={isStale} refreshKey={localRefreshKey} />;
            case TAB_VALUES:
                return <HelmReleaseValuesTab release={release} isStale={isStale} refreshKey={localRefreshKey} />;
            case TAB_EVENTS:
                return <HelmReleaseEventsTab release={release} isStale={isStale} refreshKey={localRefreshKey} />;
            default:
                return null;
        }
    };

    return (
        <div className="object-details flex flex-col h-full bg-background">
            {/* Stale Tab Banner */}
            {isStale && (
                <div className="flex items-center gap-2 px-4 py-2 bg-amber-900/30 border-b border-amber-500/50 text-amber-400 shrink-0">
                    <LockClosedIcon className="h-5 w-5" />
                    <span className="text-sm">
                        This release is from context <span className="font-medium">{tabContext}</span>.
                    </span>
                </div>
            )}

            <header className="object-heading">
                <div className="object-heading-content">
                    <h2 className="object-title">{release.name}
                        <span className="object-subtitle"><span>Helm release</span>{release.namespace} · #{release.revision} · {release.status}</span>
                    </h2>
                    <div className="object-actions">
                        <button title="Refresh" disabled={!!isStale || refreshing} onClick={handleRefresh}><ArrowPathIcon className="w-4 h-4" /></button>
                        {release.revision > 1 && <button title="Rollback" disabled={!!isStale || !canWrite}
                            onClick={() => setActiveTab(TAB_HISTORY)}><ArrowUturnLeftIcon className="w-4 h-4" /></button>}
                        <button title="Uninstall" disabled={!!isStale || !canWrite} onClick={() => handleUninstall(release)}>
                            <TrashIcon className="w-4 h-4 inspection-danger" />
                        </button>
                    </div>
                </div>
                <nav className="object-tabs">{tabs.map(t =>
                    <button key={t.id} aria-pressed={activeTab === t.id} onClick={() => setActiveTab(t.id)}>{t.label}</button>
                )}</nav>
            </header>

            {/* Content Area */}
            <div className="flex-1 min-h-0 overflow-hidden">
                {renderTabContent()}
            </div>
        </div>
    );
}
