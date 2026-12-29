import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useTabActive } from './log-viewer/TabActiveContext';
import { useDebugLogs } from '~/hooks/useDebugLogs';
import PerformanceTimeline from './inspection/PerformanceTimeline';
import { frameSampler, performanceSample, remember, type PerformanceSample } from './inspection/performanceSample';
import type { app } from 'wailsjs/go/models';
import { useUI, useConfig, useK8s, useDebug } from '~/context';
import { GetPerformanceMetrics } from 'wailsjs/go/app/App';
import TransportSection from './TransportSection';
import StoreViewsSection from './StoreViewsSection';
import { startVisibleInterval, useWindowVisible } from '~/utils/windowVisibility';
import {
    CpuChipIcon,
    CircleStackIcon,
    ArrowPathIcon,
    SignalIcon,
    PlayIcon,
    PauseIcon,
    ChartBarIcon,
    BoltIcon,
    CommandLineIcon,
    DocumentTextIcon
} from '@heroicons/react/24/outline';

// Format bytes to human readable
const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

// Format nanoseconds to readable duration
const formatNanos = (ns: number) => {
    if (ns < 1000) return `${ns}ns`;
    if (ns < 1000000) return `${(ns / 1000).toFixed(2)}us`;
    if (ns < 1000000000) return `${(ns / 1000000).toFixed(2)}ms`;
    return `${(ns / 1000000000).toFixed(2)}s`;
};

// Mini sparkline chart component
const Sparkline = ({ data, color = 'stroke-primary', height = 32, width = 100 }: { data: number[]; color?: string; height?: number; width?: number }) => {
    if (!data || data.length < 2) {
        return <div className="text-gray-600 text-xs italic">waiting...</div>;
    }

    const min = Math.min(...data);
    const max = Math.max(...data);
    const range = max - min || 1;

    const points = data.map((value: number, i: number) => {
        const x = (i / (data.length - 1)) * width;
        const y = height - ((value - min) / range) * (height - 4) - 2;
        return `${x},${y}`;
    }).join(' ');

    return (
        <svg width={width} height={height} className="overflow-visible">
            <polyline
                points={points}
                fill="none"
                className={color}
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
};

// Metric card component
const MetricCard = ({ title, value, subtitle, icon: Icon, sparklineData, sparklineColor }: { title: string; value: any; subtitle?: string; icon?: any; sparklineData?: number[]; sparklineColor?: string }) => (
    <div className="bg-surface rounded-lg p-3 border border-border">
        <div className="flex items-center justify-between mb-1">
            <div className="flex items-center gap-1.5">
                {Icon && <Icon className="h-3.5 w-3.5 text-gray-500" />}
                <span className="text-xs font-medium text-gray-400">{title}</span>
            </div>
            {sparklineData && sparklineData.length > 1 && (
                <Sparkline data={sparklineData} color={sparklineColor} />
            )}
        </div>
        <div className="text-xl font-bold text-text">{value}</div>
        {subtitle && <div className="text-xs text-gray-500 mt-0.5">{subtitle}</div>}
    </div>
);

// Section component
const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div className="mb-5">
        <h3 className="text-xs font-semibold text-gray-400 mb-2 uppercase tracking-wider">{title}</h3>
        <div className="performance-cards">
            {children}
        </div>
    </div>
);

function PerformancePanelView({
    backendMetrics,
    metricsHistory,
    isPolling, samples, setPolling, failed, retry,
}: {
    backendMetrics: app.PerformanceMetrics | null;
    metricsHistory: app.PerformanceMetrics[];
    samples: PerformanceSample[];
    isPolling: boolean;
    setPolling: (value: boolean) => void;
    failed: boolean;
    retry: () => void;
}) {
    const [activeTab, setActiveTab] = useState('overview');
    const { connectionMode } = useK8s();
    const { openConfigEditor } = useConfig();
    const { setActiveView } = useUI();
    const { isDebugMode } = useDebug();
    const { toggleDebug } = useDebugLogs();
    const streaming = connectionMode === 'streaming';
    const keepAliveCounts = samples[samples.length - 1];

    // Extract historical data for sparklines
    const heapHistory = useMemo(() =>
        metricsHistory.map((m: any) => m?.memory?.heapInuse || 0),
        [metricsHistory]);

    const goroutineHistory = useMemo(() =>
        metricsHistory.map((m: any) => m?.goroutines?.count || 0),
        [metricsHistory]);

    const watcherHistory = useMemo(() =>
        metricsHistory.map((m: any) => m?.watchers?.active || 0),
        [metricsHistory]);

    const tabs = [
        { id: 'overview', label: 'Overview' },
        { id: 'activity', label: 'Activity' },
        { id: 'memory', label: 'Memory' },
        { id: 'watchers', label: 'Watchers' },
        { id: 'store', label: 'Store' },
        { id: 'transport', label: 'Transport' },
    ];

    return (
        <div className="app-performance h-full w-full bg-background flex flex-col overflow-hidden">
            <div className="workspace-page-head">
                <h1>Performance</h1>
                <button onClick={() => openConfigEditor({ section: 'performance' })}>Tuning</button>
                <button onClick={() => setActiveView('portforwards')}>Port forwards</button>
                <button onClick={toggleDebug}>{isDebugMode ? 'Debug logs' : 'Enable debug logs'}</button>
                <button aria-label={isPolling ? 'Pause samples' : 'Resume samples'} onClick={() => setPolling(!isPolling)}>
                    {isPolling ? <PauseIcon className="h-3.5 w-3.5" /> : <PlayIcon className="h-3.5 w-3.5" />}
                    {isPolling ? 'Pause' : 'Resume'}
                </button>
                <span className={isPolling && !failed ? 'inspection-good' : ''}>
                    {failed ? 'Unavailable' : isPolling ? 'Live' : 'Paused'}
                </span>
            </div>
            <div className="object-tabs">
                {tabs.map(tab => <button key={tab.id} aria-pressed={tab.id === activeTab}
                    onClick={() => setActiveTab(tab.id)}>{tab.label}</button>)}
            </div>
            {failed && <div role="alert" className="inspection-message warning">
                Unable to read app metrics. {backendMetrics && 'Keeping the last sample. '}
                <button className="inspection-link" onClick={retry}>Retry</button>
            </div>}
            {!backendMetrics && !failed && <div className="p-4" role="status">Loading app metrics…</div>}
            {backendMetrics && <div className="flex-1 overflow-auto p-3" key={activeTab}>
                {activeTab === 'overview' && (
                    <>
                        <PerformanceTimeline history={samples} paused={!isPolling} pause={() => setPolling(false)} />
                        <Section title="Go Runtime">
                            <MetricCard
                                title="Heap Used"
                                icon={CircleStackIcon}
                                value={formatBytes(backendMetrics.memory?.heapInuse || 0)}
                                subtitle={`of ${formatBytes(backendMetrics.memory?.heapSys || 0)} sys`}
                                sparklineData={heapHistory}
                                sparklineColor="stroke-blue-400"
                            />
                            <MetricCard
                                title="Goroutines"
                                icon={CpuChipIcon}
                                value={backendMetrics.goroutines?.count || 0}
                                subtitle={`Peak: ${backendMetrics.goroutines?.maxObserved || 0}`}
                                sparklineData={goroutineHistory}
                                sparklineColor="stroke-green-400"
                            />
                            <MetricCard
                                title="GC Cycles"
                                icon={ArrowPathIcon}
                                value={backendMetrics.gc?.numGC || 0}
                                subtitle={`Last: ${formatNanos(backendMetrics.gc?.lastGCPauseNs || 0)}`}
                            />
                            <MetricCard
                                title="Go memory from OS"
                                icon={CircleStackIcon}
                                value={formatBytes(backendMetrics.memory?.sys || 0)}
                                subtitle="Total from OS"
                            />
                        </Section>

                        <Section title="Active Resources">
                            <MetricCard
                                title="Watchers"
                                icon={SignalIcon}
                                value={backendMetrics.watchers?.active || 0}
                                subtitle={streaming
                                    ? `Created: ${backendMetrics.watchers?.totalCreated || 0} / Cleaned: ${backendMetrics.watchers?.totalCleaned || 0}`
                                    : 'None in polling mode'}
                                sparklineData={watcherHistory}
                                sparklineColor="stroke-yellow-400"
                            />
                            <MetricCard
                                title="Port Forwards"
                                icon={SignalIcon}
                                value={backendMetrics.portForwards?.active || 0}
                                subtitle={`${backendMetrics.portForwards?.configs || 0} configs`}
                            />
                            <MetricCard
                                title="Log Streams"
                                icon={SignalIcon}
                                value={backendMetrics.logStreams?.active || 0}
                                subtitle={streaming ? 'Followed logs only' : 'None in polling mode'}
                            />
                            <MetricCard
                                title="Ingress Forward"
                                icon={SignalIcon}
                                value={backendMetrics.ingressForwards?.active || 0}
                            />
                        </Section>

                        <Section title="Kept-Alive Tabs">
                            <MetricCard
                                title="Shell Tabs"
                                icon={CommandLineIcon}
                                value={keepAliveCounts.shells}
                                subtitle="In this window, including inactive tabs"
                            />
                            <MetricCard
                                title="Log Tabs"
                                icon={DocumentTextIcon}
                                value={keepAliveCounts.logs}
                                subtitle={streaming ? 'Streaming connections' : 'Polled, not streamed'}
                            />
                        </Section>

                        <Section title="Metrics Requests">
                            <MetricCard
                                title="Total"
                                icon={ChartBarIcon}
                                value={backendMetrics.metricsRequests?.total || 0}
                                subtitle="All-time requests"
                            />
                            <MetricCard
                                title="Pending"
                                icon={ArrowPathIcon}
                                value={backendMetrics.metricsRequests?.pending || 0}
                                subtitle="In-flight requests"
                            />
                            <MetricCard
                                title="Completed"
                                icon={ChartBarIcon}
                                value={backendMetrics.metricsRequests?.completed || 0}
                                subtitle="Successfully finished"
                            />
                            <MetricCard
                                title="Cancelled"
                                icon={BoltIcon}
                                value={backendMetrics.metricsRequests?.canceled || 0}
                                subtitle="Stale requests cancelled"
                            />
                        </Section>

                        <Section title="List Requests">
                            <MetricCard
                                title="Total"
                                icon={ChartBarIcon}
                                value={backendMetrics.listRequests?.total || 0}
                                subtitle="All-time requests"
                            />
                            <MetricCard
                                title="Pending"
                                icon={ArrowPathIcon}
                                value={backendMetrics.listRequests?.pending || 0}
                                subtitle="In-flight requests"
                            />
                            <MetricCard
                                title="Completed"
                                icon={ChartBarIcon}
                                value={backendMetrics.listRequests?.completed || 0}
                                subtitle="Successfully finished"
                            />
                            <MetricCard
                                title="Cancelled"
                                icon={BoltIcon}
                                value={backendMetrics.listRequests?.canceled || 0}
                                subtitle="Stale requests cancelled"
                            />
                        </Section>
                    </>
                )}

                {activeTab === 'activity' && (
                    <>
                        <Section title="Event Summary">
                            <MetricCard
                                title="Total Events"
                                icon={BoltIcon}
                                value={backendMetrics.activity?.totalEvents?.toLocaleString() || 0}
                                subtitle={`Since startup`}
                            />
                            <MetricCard
                                title="Tracking Duration"
                                icon={ChartBarIcon}
                                value={`${Math.floor((backendMetrics.activity?.windowDuration || 0) / 1000)}s`}
                                subtitle="Time window"
                            />
                        </Section>

                        <div className="mb-5">
                            <h3 className="text-xs font-semibold text-gray-400 mb-2 uppercase tracking-wider">
                                Top Event Sources (sorted by total events)
                            </h3>
                            <div className="bg-surface-light rounded-lg border border-border overflow-auto">
                                {(backendMetrics.activity?.topWatchers || []).length === 0 ? (
                                    <div className="text-gray-500 text-sm p-4">No events recorded yet</div>
                                ) : (
                                    <table className="w-full text-xs">
                                        <thead>
                                            <tr className="border-b border-border bg-surface">
                                                <th className="text-left py-2 px-3 font-medium text-gray-400">Watcher</th>
                                                <th className="text-right py-2 px-2 font-medium text-gray-400 w-20">Added</th>
                                                <th className="text-right py-2 px-2 font-medium text-gray-400 w-20">Modified</th>
                                                <th className="text-right py-2 px-2 font-medium text-gray-400 w-20">Deleted</th>
                                                <th className="text-right py-2 px-2 font-medium text-gray-400 w-20">Total</th>
                                                <th className="text-right py-2 px-3 font-medium text-gray-400 w-24">Rate</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {backendMetrics.activity.topWatchers?.map((watcher: any, i: number) => {
                                                const isHot = watcher.eventsPerSec > 1;
                                                const isWarm = watcher.eventsPerSec > 0.1;
                                                return (
                                                    <tr
                                                        key={watcher.key}
                                                        className={`border-b border-border/50 last:border-0 ${
                                                            isHot ? 'bg-red-500/10' : isWarm ? 'bg-yellow-500/5' : ''
                                                        }`}
                                                    >
                                                        <td className="py-2 px-3 font-mono text-gray-300">
                                                            <div className="flex items-center gap-2">
                                                                {isHot && <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />}
                                                                {!isHot && isWarm && <span className="w-2 h-2 rounded-full bg-yellow-500" />}
                                                                {watcher.key}
                                                            </div>
                                                        </td>
                                                        <td className="py-2 px-2 text-right text-green-400">{watcher.added}</td>
                                                        <td className="py-2 px-2 text-right text-blue-400">{watcher.modified}</td>
                                                        <td className="py-2 px-2 text-right text-red-400">{watcher.deleted}</td>
                                                        <td className="py-2 px-2 text-right font-semibold text-text">{watcher.totalEvents}</td>
                                                        <td className={`py-2 px-3 text-right font-mono ${
                                                            isHot ? 'text-red-400 font-semibold' : isWarm ? 'text-yellow-400' : 'text-gray-500'
                                                        }`}>
                                                            {watcher.eventsPerSec.toFixed(2)}/s
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                )}
                            </div>
                            <p className="text-xs text-gray-600 mt-2">
                                Hot watchers (&gt;1 event/s) are highlighted in red. Warm watchers (&gt;0.1 event/s) in yellow.
                            </p>
                        </div>
                    </>
                )}

                {activeTab === 'memory' && (
                    <>
                        <Section title="Heap Memory">
                            <MetricCard title="Heap Alloc" value={formatBytes(backendMetrics.memory?.heapAlloc || 0)} />
                            <MetricCard title="Heap Sys" value={formatBytes(backendMetrics.memory?.heapSys || 0)} />
                            <MetricCard title="Heap Idle" value={formatBytes(backendMetrics.memory?.heapIdle || 0)} />
                            <MetricCard title="Heap In Use" value={formatBytes(backendMetrics.memory?.heapInuse || 0)} />
                            <MetricCard title="Heap Released" value={formatBytes(backendMetrics.memory?.heapReleased || 0)} />
                        </Section>

                        <Section title="Stack & Other">
                            <MetricCard title="Stack In Use" value={formatBytes(backendMetrics.memory?.stackInuse || 0)} />
                            <MetricCard title="Stack Sys" value={formatBytes(backendMetrics.memory?.stackSys || 0)} />
                            <MetricCard title="MSpan In Use" value={formatBytes(backendMetrics.memory?.mspanInuse || 0)} />
                            <MetricCard title="MCache In Use" value={formatBytes(backendMetrics.memory?.mcacheInuse || 0)} />
                        </Section>

                        <Section title="Totals">
                            <MetricCard title="Total Allocated" value={formatBytes(backendMetrics.memory?.totalAlloc || 0)} subtitle="Cumulative" />
                            <MetricCard title="Go memory from OS" value={formatBytes(backendMetrics.memory?.sys || 0)} subtitle="From OS" />
                        </Section>

                        <Section title="Garbage Collection">
                            <MetricCard title="GC Cycles" value={backendMetrics.gc?.numGC || 0} />
                            <MetricCard title="Last GC Pause" value={formatNanos(backendMetrics.gc?.lastGCPauseNs || 0)} />
                            <MetricCard title="Total GC Pause" value={formatNanos(backendMetrics.gc?.totalPauseNs || 0)} />
                            <MetricCard title="Next GC Target" value={formatBytes(backendMetrics.gc?.nextGCBytes || 0)} />
                            <MetricCard
                                title="GC CPU Fraction"
                                value={`${((backendMetrics.gc?.gcCPUFraction || 0) * 100).toFixed(4)}%`}
                            />
                        </Section>
                    </>
                )}

                {activeTab === 'store' && (
                    <StoreViewsSection
                        metrics={backendMetrics}
                        previous={metricsHistory.length > 1 ? metricsHistory[metricsHistory.length - 2] : null}
                    />
                )}

                {activeTab === 'transport' && <>
                    <p className="performance-hint mb-2">Transport shows live browser counters independently of backend sampling.</p>
                    <TransportSection />
                </>}

                {activeTab === 'watchers' && (
                    <>
                        <Section title="Watcher Statistics">
                            <MetricCard title="Active" value={backendMetrics.watchers?.active || 0} />
                            <MetricCard title="Total Created" value={backendMetrics.watchers?.totalCreated || 0} />
                            <MetricCard title="Total Cleaned" value={backendMetrics.watchers?.totalCleaned || 0} />
                        </Section>

                        <div className="mb-5">
                            <h3 className="text-xs font-semibold text-gray-400 mb-2 uppercase tracking-wider">Active Watcher Keys</h3>
                            <div className="bg-surface-light rounded-lg border border-border p-3 max-h-64 overflow-auto">
                                {(backendMetrics.watchers?.watcherKeys || []).length === 0 ? (
                                    <div className="text-gray-500 text-sm">No active watchers</div>
                                ) : (
                                    <ul className="space-y-1 text-xs font-mono">
                                        {backendMetrics.watchers.watcherKeys?.map((key: any, i: number) => (
                                            <li key={i} className="text-gray-300 py-1 border-b border-border/50 last:border-0">
                                                {key}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        </div>
                    </>
                )}
            </div>}
        </div>
    );
}

const HISTORY_LIMIT = 60; // ~90 seconds at the default 1.5s interval

// Kept at module level so sparklines survive the tab being unmounted while inactive.
let cachedHistory: app.PerformanceMetrics[] = [];
let cachedSamples: PerformanceSample[] = [];
let cachedUserPolling = true;

export default function PerformancePanel() {
    const { bottomTabs } = useUI();
    const { getConfig } = useConfig();
    const pollInterval = getConfig('performance.pollIntervalMs') ?? 1500;
    const windowVisible = useWindowVisible();
    const isActive = useTabActive();
    const tabs = useRef(bottomTabs);
    tabs.current = bottomTabs;
    const [history, setHistory] = useState(cachedHistory);
    const [samples, setSamples] = useState(cachedSamples);
    const [userPolling, setUserPolling] = useState(cachedUserPolling);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const shouldPoll = userPolling && isActive && windowVisible;

    useEffect(() => {
        if (!shouldPoll) return;
        let cancelled = false;
        let pending = false;
        const frames = frameSampler();
        let handle: number;
        const onFrame = (time: number) => {
            frames.frame(time);
            handle = requestAnimationFrame(onFrame);
        };
        handle = requestAnimationFrame(onFrame);
        const stop = startVisibleInterval(async () => {
            if (pending) return;
            pending = true;
            await Promise.resolve();
            if (cancelled) return;
            try {
                const metrics = await GetPerformanceMetrics();
                if (cancelled) return;
                if (!Number.isFinite(metrics?.timestamp)) throw new Error('Invalid performance metrics');
                const sample = performanceSample(metrics, frames.sample(), tabs.current, pollInterval);
                cachedHistory = [...cachedHistory, metrics].slice(-HISTORY_LIMIT);
                cachedSamples = remember(cachedSamples, sample);
                setHistory(cachedHistory);
                setSamples(cachedSamples);
                setFailed(false);
            } catch {
                if (!cancelled) setFailed(true);
            } finally {
                pending = false;
            }
        }, pollInterval);
        return () => {
            cancelled = true;
            stop();
            cancelAnimationFrame(handle);
        };
    }, [shouldPoll, pollInterval, attempt]);

    const setPolling = (value: boolean) => {
        cachedUserPolling = value;
        setUserPolling(value);
    };

    return <PerformancePanelView
        backendMetrics={history[history.length - 1]}
        metricsHistory={history} samples={samples}
        isPolling={userPolling} setPolling={setPolling} failed={failed}
        retry={() => { setPolling(true); setAttempt(n => n + 1); }}
    />;
}
