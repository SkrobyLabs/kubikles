import { useEffect, useLayoutEffect, useRef } from 'react';
import { useConfig } from '~/context';
import { useLogSearch } from '../log-viewer/useLogSearch';

const sample = Array.from({ length: 41 }, (_, i) => ({
    timestamp: `12:08:${String(i + 10).padStart(2, '0')}`,
    content: i === 20
        ? 'WARN  request=3ca2 route=/checkout/confirm from=orders-api service=inventory-worker status=503 cause=timeout upstream=stock.example.svc.cluster.local duration=3.4s attempts=2 retry=delayed'
        : `INFO  ${['queue ready', 'batch received', 'response sent', 'worker ready'][i % 4]} · ${i + 1}`,
}));

export default function LogPreview() {
    const { config, getConfig } = useConfig();
    const { lineWrap, showTimestamps, liveLines, position, search } = config.logs;
    const result = useLogSearch({ logs: sample, getConfig, getSafeConfig: getConfig, initialSearch: 'timeout', shortcuts: false });
    const box = useRef<HTMLDivElement>(null);
    const { setIsRegex, setFilterOnly, setSearchOnEnter, setContextLinesBefore, setContextLinesAfter } = result;
    useEffect(() => {
        setIsRegex(search.useRegex);
        setFilterOnly(search.filterOnly);
        setSearchOnEnter(search.searchOnEnter);
        setContextLinesBefore(search.contextLinesBefore);
        setContextLinesAfter(search.contextLinesAfter);
    }, [search, setIsRegex, setFilterOnly, setSearchOnEnter, setContextLinesBefore, setContextLinesAfter]);

    useLayoutEffect(() => {
        const list = box.current!;
        const align = () => {
            const match = list.querySelector('mark');
            if (!match) {
                list.scrollTop = position === 'end' ? list.scrollHeight : 0;
                list.scrollLeft = 0;
                return;
            }
            const bounds = list.getBoundingClientRect();
            const rect = match.getBoundingClientRect();
            const zoom = bounds.width / list.offsetWidth || 1;
            list.scrollTop += (rect.top - bounds.top + rect.height / 2) / zoom - list.clientHeight / 2;
            list.scrollLeft += (rect.left - bounds.left + rect.width / 2) / zoom - list.clientWidth / 2;
        };
        const observer = new ResizeObserver(align);
        observer.observe(list);
        align();
        return () => observer.disconnect();
    }, [result.getRow, result.searchTerm, lineWrap, position, showTimestamps]);

    return <aside className="preference-preview">
        <h4>Sample stream</h4>
        <p>{liveLines.toLocaleString()} lines per live stream · Opens at {position === 'all' ? 'all available lines' : position}</p>
        <input type="search" className="workspace-filter block my-2" aria-label="Search sample logs"
            value={result.searchInput} onChange={e => e.target.value ? result.setSearchInput(e.target.value) : result.clearSearchInput()}
            onKeyDown={result.handleSearchKeyDown}/>
        <span>{search.useRegex ? 'Regex' : 'Text'} · {search.searchOnEnter ? 'Enter to search' : `After ${search.debounceMs} ms`}</span>
        {result.regexError && <p role="alert" className="inspection-warning">{result.regexError}</p>}
        <div ref={box} tabIndex={0} role="region" aria-label="Sample log results"
            className="preference-logs" style={{ whiteSpace: lineWrap ? 'pre-wrap' : 'pre' }}>
            {result.displayLogs.map((row, index) => {
                if (row.isSkipIndicator) return <div key={index}>… {row.skippedCount} skipped</div>;
                const message = row.content;
                const hit = row.isMatch && result.searchRegex ? new RegExp(result.searchRegex.source, 'i').exec(message) : null;
                return <div key={index}>
                    {showTimestamps && <time>{row.timestamp} </time>}
                    {hit ? <>{message.slice(0, hit.index)}<mark>{hit[0]}</mark>{message.slice(hit.index + hit[0].length)}</> : message}
                </div>;
            })}
            {result.displayCount === 0 && 'No matching entries'}
        </div>
        <p>{result.searchTerm ? `${result.matchCount} matching lines` : 'All sample lines'} · Defaults apply to new log tabs.</p>
    </aside>;
}
