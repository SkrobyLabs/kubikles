import { useCallback, useEffect, useRef, useState } from 'react';
import { GetHelmChartVersions, ListChartSources, SearchChartInSource } from 'wailsjs/go/app/App';
import type { helm } from 'wailsjs/go/models';

interface SearchLogEntry {
    time: Date;
    message: string;
    type: 'info' | 'warn' | 'error' | 'success';
}

const emptyProgress = { current: 0, total: 0, currentSource: '' };

// Each new search or selection invalidates all earlier responses. In
// particular a slow automatic probe cannot override a manual selection.
export function useChartSources(chart: string, currentVersion: string) {
    const generation = useRef(0);
    const [searchMode, setSearchMode] = useState<'auto' | 'manual'>('auto');
    const [loading, setLoading] = useState(true);
    const [loadingVersions, setLoadingVersions] = useState(false);
    const [error, setError] = useState('');
    const [searchProgress, setSearchProgress] = useState(emptyProgress);
    const [searchLogs, setSearchLogs] = useState<SearchLogEntry[]>([]);
    const [allSources, setAllSources] = useState<helm.ChartSourceInfo[]>([]);
    const [chartSources, setChartSources] = useState<helm.ChartSource[]>([]);
    const [versions, setVersions] = useState<helm.ChartVersion[]>([]);
    const [selectedVersion, setSelectedVersion] = useState('');
    const [selectedSourceName, setSelectedSourceName] = useState('');

    const log = useCallback((message: string, type: SearchLogEntry['type']) =>
        setSearchLogs(previous => [...previous, { message, type, time: new Date() }]), []);

    const begin = useCallback((sourceName = '') => {
        setError('');
        setSelectedSourceName(sourceName);
        setVersions([]);
        setSelectedVersion('');
        setLoading(false);
        setLoadingVersions(false);
        setSearchProgress(emptyProgress);
        return ++generation.current;
    }, []);

    const loadVersions = useCallback(async (id: number, source: helm.ChartSource) => {
        setSelectedSourceName(source.repoName);
        setLoadingVersions(true);
        try {
            const available: helm.ChartVersion[] = source.versions?.length ? source.versions
                : await GetHelmChartVersions(source.repoName, source.chartName);
            if (id !== generation.current) return;
            if (!available?.length) {
                setError('No chart versions available in ' + source.repoName);
                return;
            }
            setVersions(available);
            const current = available.find(version => version.version === currentVersion);
            setSelectedVersion((current || available[0]).version);
        } catch (cause) {
            if (id === generation.current) setError('Could not load versions. ' + String(cause));
        } finally {
            if (id === generation.current) setLoadingVersions(false);
        }
    }, [currentVersion]);

    const finishSearch = useCallback((found: helm.ChartSource[]) => {
        const id = begin();
        const sorted = [...found].sort((a, b) => a.priority - b.priority);
        setChartSources(sorted);
        if (sorted.length) void loadVersions(id, sorted[0]);
    }, [begin, loadVersions]);

    const performSearch = useCallback(async () => {
        const id = begin();
        setSearchMode('auto');
        setLoading(true);
        setSearchLogs([]);
        setChartSources([]);
        try {
            const sources: helm.ChartSourceInfo[] = await ListChartSources() || [];
            if (id !== generation.current) return;
            setAllSources(sources);
            if (!sources.length) {
                log('No chart sources configured', 'warn');
                return;
            }
            log(`Searching for ${chart} across ${sources.length} sources`, 'info');
            const found: helm.ChartSource[] = [];
            for (const [index, source] of sources.entries()) {
                setSearchProgress({ current: index + 1, total: sources.length, currentSource: source.name });
                try {
                    const result: helm.ChartSearchResult = await SearchChartInSource(source.name, chart);
                    if (id !== generation.current) return;
                    if (result.log) log(`${result.log} (${result.duration}ms)`, result.found ? 'success' : 'info');
                    if (result.found && result.source) {
                        found.push(result.source);
                        setChartSources([...found]);
                    }
                } catch (cause) {
                    if (id !== generation.current) return;
                    log(`[${source.name}] ${String(cause)}`, 'error');
                }
            }
            log(`Search complete. Found ${chart} in ${found.length} sources.`, found.length ? 'success' : 'warn');
            finishSearch(found);
        } catch (cause) {
            if (id === generation.current) {
                setError('Could not search chart sources. ' + String(cause));
                log(String(cause), 'error');
            }
        } finally {
            if (id === generation.current) setLoading(false);
        }
    }, [begin, chart, finishSearch, log]);

    useEffect(() => {
        void performSearch();
        return () => { generation.current++; };
    }, [performSearch]);

    function handleStopSearch() {
        log('Search stopped. Using sources already checked.', 'warn');
        finishSearch(chartSources);
    }

    async function handleSwitchToManual() {
        const id = begin();
        setSearchMode('manual');
        setChartSources([]);
        if (allSources.length) return;
        try {
            const sources = await ListChartSources();
            if (id === generation.current) setAllSources(sources || []);
        } catch (cause) {
            if (id === generation.current) setError('Could not list sources. ' + String(cause));
        }
    }

    async function handleManualSourceSelect(sourceName: string) {
        const id = begin(sourceName);
        setChartSources([]);
        setLoadingVersions(true);
        try {
            const result: helm.ChartSearchResult = await SearchChartInSource(sourceName, chart);
            if (id !== generation.current) return;
            log(result.log || 'Checked ' + sourceName, result.found ? 'success' : 'warn');
            if (result.found && result.source) {
                setChartSources([result.source]);
                await loadVersions(id, result.source);
            } else {
                setError(`Chart "${chart}" not found in ${sourceName}`);
            }
        } catch (cause) {
            if (id === generation.current) setError('Could not check source. ' + String(cause));
        } finally {
            if (id === generation.current) setLoadingVersions(false);
        }
    }

    function handleSourceChange(repoName: string) {
        const source = chartSources.find(entry => entry.repoName === repoName);
        if (source) void loadVersions(begin(repoName), source);
    }

    return {
        loading, loadingVersions, error, searchMode, searchProgress, searchLogs, allSources, chartSources,
        selectedSourceName, selectedSource: chartSources.find(source => source.repoName === selectedSourceName),
        versions, selectedVersion, setSelectedVersion, performSearch, handleStopSearch, handleSwitchToManual,
        handleManualSourceSelect, handleSourceChange,
    };
}
