import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
    DiffResources,
    ListNamespacesForContext,
    ListResourceNamesForContext
} from 'wailsjs/go/app/App';
import { useK8s } from '~/context';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import './diagnostics.css';
import SearchSelect from '~/components/shared/SearchSelect';
import {
    ArrowsRightLeftIcon,
    ArrowPathIcon,
    XMarkIcon
} from '@heroicons/react/24/outline';

const clusterKind = (kind: string) => ['clusterrole', 'clusterrolebinding'].includes(kind.toLowerCase());
const RESOURCE_TYPES = [
    { value: 'deployment', label: 'Deployment' },
    { value: 'statefulset', label: 'StatefulSet' },
    { value: 'daemonset', label: 'DaemonSet' },
    { value: 'pod', label: 'Pod' },
    { value: 'service', label: 'Service' },
    { value: 'configmap', label: 'ConfigMap' },
    { value: 'secret', label: 'Secret' },
    { value: 'ingress', label: 'Ingress' },
    { value: 'job', label: 'Job' },
    { value: 'cronjob', label: 'CronJob' },
    { value: 'pvc', label: 'PVC' },
    { value: 'serviceaccount', label: 'ServiceAccount' },
    { value: 'role', label: 'Role' },
    { value: 'rolebinding', label: 'RoleBinding' },
    { value: 'clusterrole', label: 'ClusterRole' },
    { value: 'clusterrolebinding', label: 'ClusterRoleBinding' },
    { value: 'networkpolicy', label: 'NetworkPolicy' },
    { value: 'hpa', label: 'HPA' }
];

// Helper to fetch resource names - uses generic ListResourceNamesForContext for all types.
// This ensures consistent context selection across all resource types.
const fetchResourceNamesByType = async (type: string, namespace: string, context = '') => {
    // ListResourceNamesForContext returns [{name, namespace}] for all supported types
    return ListResourceNamesForContext(context, type, namespace);
};

type ManifestLine = { text: string; number: number; type: 'same' | 'added' | 'removed' };
type ManifestRow = { left?: ManifestLine; right?: ManifestLine; header?: string; block: number };
type Field = { type: string; path: string; old?: string; new?: string };
type Comparison = {
    sourceYaml?: string; targetYaml?: string; unifiedDiff: string; sourceExists: boolean; targetExists: boolean;
    changes?: Field[]; hasChanges: boolean; changeCount: number;
};

function manifestRows(result: Comparison, split: boolean) {
    const rows: ManifestRow[] = [];
    let from = 0, to = 0, block = 0;
    const lines = result.unifiedDiff ? result.unifiedDiff.trimEnd().split('\n') :
        (result.sourceYaml || '').trimEnd().split('\n').map(line => ' ' + line);
    for (let i = 0; i < lines.length;) {
        const line = lines[i];
        if (i < 2 && (line.startsWith('--- ') || line.startsWith('+++ '))) { i++; continue; }
        const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        if (hunk) {
            from = Number(hunk[1]) - 1;
            to = Number(hunk[2]) - 1;
            rows.push({ header: line, block: 0 });
            i++;
        } else if (/^[+-]/.test(line)) {
            // Pair only adjacent removals/insertions. Shared lines consume
            // one line on each side, even after unequal runs of edits.
            const left: ManifestLine[] = [], right: ManifestLine[] = [];
            block++;
            while (i < lines.length && /^[+-]/.test(lines[i])) {
                const change = lines[i++];
                if (change[0] === '-') left.push({ text: change.slice(1), number: ++from, type: 'removed' });
                else right.push({ text: change.slice(1), number: ++to, type: 'added' });
            }
            if (split) {
                for (let j = 0; j < Math.max(left.length, right.length); j++) rows.push({ left: left[j], right: right[j], block });
            } else {
                left.forEach(item => rows.push({ left: item, block }));
                right.forEach(item => rows.push({ right: item, block }));
            }
        } else {
            const text = line.startsWith(' ') ? line.slice(1) : line;
            rows.push({ block: 0, left: { number: ++from, text, type: 'same' }, right: { number: ++to, text, type: 'same' } });
            i++;
        }
    }
    return rows;
}

function CodeCell({ item, unified }: { item?: ManifestLine; unified?: ManifestRow }) {
    return <div className="manifest-cell" data-change={item?.type || 'gap'}>
        <span>{unified ? unified.left?.number : item?.number}</span>
        {unified && <span>{unified.right?.number}</span>}
        <span>{item?.type === 'added' ? '+' : item?.type === 'removed' ? '−' : ''}</span>
        <code>{item?.text}</code>
    </div>;
}

function DiffReview({ result, left, right }: { result: Comparison; left: string; right: string }) {
    const [mode, setMode] = useState('split');
    const [onlyChanges, setOnlyChanges] = useState(false);
    const [current, setCurrent] = useState(0);
    const list = useRef<VirtuosoHandle>(null);
    const fields = useMemo(() => [...result.changes || []].sort((a,b) => a.type.localeCompare(b.type) || a.path.localeCompare(b.path)), [result]);
    const rows = useMemo(() => manifestRows(result, mode === 'split').filter(row => !onlyChanges || row.block), [result, onlyChanges, mode]);
    const steps = useMemo(() => mode === 'changes' ? fields.map((_, i) => i)
        : rows.flatMap((row, i) => row.block && row.block !== rows[i-1]?.block ? [i] : []), [fields, rows, mode]);
    useEffect(() => {
        setCurrent(0);
        list.current?.scrollToIndex({ index: 0 });
    }, [mode, onlyChanges, result]);
    function move(by: number) {
        if (!steps.length) return;
        const next = (current + by + steps.length) % steps.length;
        setCurrent(next);
        list.current?.scrollToIndex({ index: steps[next], align: 'center' });
    }
    return <section className="manifest-review" aria-label="Comparison" tabIndex={0} onKeyDown={event => {
        if (!['ArrowDown', 'ArrowUp'].includes(event.key) || event.altKey || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        move(event.key === 'ArrowDown' ? 1 : -1);
    }}>
        <div className="diagnostic-tools">
            {(!result.sourceExists || !result.targetExists) && <span className="inspection-warning">
                {[!result.sourceExists && 'Source not found', !result.targetExists && 'Target not found'].filter(Boolean).join(' · ')}
            </span>}
            {result.sourceExists && result.targetExists && <b>{result.hasChanges ? `${result.changeCount} differences found` : 'Resources are identical'}</b>}
            <div className="workspace-segment">
                {['Split', 'Unified', 'Changes'].map(label => <button key={label} aria-pressed={mode === label.toLowerCase()}
                    onClick={() => setMode(label.toLowerCase())}>{label}</button>)}
            </div>
            {mode !== 'changes' && <label><input type="checkbox" checked={onlyChanges} onChange={e => setOnlyChanges(e.target.checked)} />Changes only</label>}
            <span className="ml-auto" role="status">{steps.length ? `${current+1} / ${steps.length} ${mode === 'changes' ? 'fields' : 'blocks'}` : 'No changes'}</span>
            <button className="workspace-control" onClick={() => move(-1)} aria-label="Previous change" disabled={!steps.length}>↑</button>
            <button className="workspace-control" onClick={() => move(1)} aria-label="Next change" disabled={!steps.length}>↓</button>
        </div>
        <div className="manifest-pair manifest-labels"><b>{left}</b><b>{right}</b></div>
        {mode === 'changes' ? <Virtuoso ref={list} key={mode} data={fields} itemContent={(index, change) =>
            <div className="manifest-field" aria-current={index === current}>
                <b>{change.type} · {change.path}</b>
                <div className="manifest-pair"><code>{change.old ?? '—'}</code><code>{change.new ?? '—'}</code></div>
            </div>} /> :
            <Virtuoso ref={list} key={mode} data={rows} itemContent={(_, row) =>
                row.header ? <code>{row.header}</code> :
                <div className={mode === 'split' ? 'manifest-pair' : 'manifest-unified'} aria-current={row.block === current + 1}>
                    {mode === 'split' ? <><CodeCell item={row.left} /><CodeCell item={row.right} /></> : <CodeCell unified={row} item={row.left || row.right} />}
                </div>} />}
    </section>;
}

function ResourceSelector({ id, label, data, onChange, contexts = [], defaultNamespaces = [] }: { id: string; label: string; data: any; onChange: (data: any) => void; contexts?: string[]; defaultNamespaces?: string[] }) {
    const scopeKey = useRef(0);
    const [notice, setNotice] = useState('');
    const [nsError, setNsError] = useState('');
    const contextOptions = useMemo(() => ['', ...contexts], [contexts]);
    const [availableResources, setAvailableResources] = useState<string[]>([]);
    const [loadingResources, setLoadingResources] = useState(false);
    const [namespaceOptions, setNamespaceOptions] = useState<string[]>(defaultNamespaces);
    const [loadingNamespaces, setLoadingNamespaces] = useState(false);

    // Fetch namespaces when context changes
    useEffect(() => {
        let mounted = true;
        setNsError('');
        setNamespaceOptions([]);
        const fetchNamespaces = async () => {
            setLoadingNamespaces(true);
            try {
                const namespaces = await ListNamespacesForContext(data.context || '');
                const namespaceNames = (namespaces || [])
                    .map((ns: any) => ns.metadata?.name)
                    .filter(Boolean)
                    .sort();
                if (mounted) setNamespaceOptions(namespaceNames);
            } catch (err: any) {
                if (!mounted) return;
                setNsError('Namespace list unavailable · ' + String(err));
                if (!data.context) setNamespaceOptions(defaultNamespaces);
            } finally {
                if (mounted) setLoadingNamespaces(false);
            }
        };
        fetchNamespaces();
        return () => { mounted = false; };
    }, [data.context, defaultNamespaces]);

    // Fetch function that can be called on mount and on dropdown open
    const fetchResources = useCallback(async () => {
        // Cluster-scoped resources don't need namespace
        const id = ++scopeKey.current;
        setNotice('');
        const isClusterScoped = clusterKind(data.kind);
        if (!data.kind || (!isClusterScoped && !data.namespace)) {
            setAvailableResources([]);
            setLoadingResources(false);
            return;
        }

        setLoadingResources(true);
        try {
            // ListResourceNamesForContext returns [{name, namespace}] objects
            const resources = await fetchResourceNamesByType(data.kind, data.namespace, data.context);
            const resourceNames = (resources || [])
                .map((r: any) => r.name)
                .filter(Boolean)
                .sort();
            if (id === scopeKey.current) setAvailableResources(resourceNames);
        } catch (err: any) {
            if (id !== scopeKey.current) return;
            setNotice('Resource list unavailable · ' + String(err));
            setAvailableResources([]);
        } finally {
            if (id === scopeKey.current) setLoadingResources(false);
        }
    }, [data.kind, data.namespace, data.context]);

    // Fetch on mount and when type/namespace/context changes
    useEffect(() => {
        setAvailableResources([]);
        fetchResources();
        return () => { scopeKey.current++; };
    }, [fetchResources]);

    return (
        <div className="space-y-2">
            <h3 className="text-sm font-medium text-text">{label}</h3>
            {(notice || nsError) && <div className="diagnostic-notices">{notice || nsError}</div>}
            <div className="grid grid-cols-2 gap-2">
                {contexts.length > 1 && (
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Context</label>
                        <SearchSelect
                            key={`${id}-context`}
                            options={contextOptions}
                            value={data.context}
                            onChange={(val: any) => onChange({ ...data, context: val, name: '' })}
                            placeholder="(Current)"
                            getOptionLabel={(ctx: any) => ctx === '' ? '(Current)' : ctx}
                            preserveOrder={true}
                        />
                    </div>
                )}
                <div>
                    <label className="block text-xs text-gray-400 mb-1">Type</label>
                    <SearchSelect
                        key={`${id}-type`}
                        options={RESOURCE_TYPES}
                        value={data.kind}
                        onChange={(val: any) => onChange({ ...data, kind: val, name: '' })}
                        placeholder="Select type..."
                        getOptionValue={(rt: any) => rt.value}
                        getOptionLabel={(rt: any) => rt.label}
                        preserveOrder={true}
                    />
                </div>
                <div>
                    <label className="block text-xs text-gray-400 mb-1">
                        Namespace {loadingNamespaces && <span className="text-gray-500">(loading...)</span>}
                    </label>
                    <SearchSelect
                        key={`${id}-namespace`}
                        options={namespaceOptions}
                        value={clusterKind(data.kind) ? 'Cluster scope' : data.namespace}
                        onChange={(val: any) => onChange({ ...data, namespace: val, name: '' })}
                        placeholder={loadingNamespaces ? "Loading..." : "Select namespace..."}
                        disabled={loadingNamespaces || clusterKind(data.kind)}
                    />
                </div>
                <div>
                    <label className="block text-xs text-gray-400 mb-1">
                        Name {loadingResources && <span className="text-gray-500">(loading...)</span>}
                    </label>
                    <SearchSelect
                        key={`${id}-name`}
                        options={availableResources}
                        value={data.name}
                        onChange={(val: any) => onChange({ ...data, name: val })}
                        placeholder={loadingResources ? "Loading..." : "Select resource..."}
                        disabled={loadingResources}
                        onOpen={fetchResources}
                    />
                </div>
            </div>
        </div>
    );
}

export default function ResourceDiff({
    initialSource = {},
    initialTarget = {},
    onClose
}: { initialSource?: any; initialTarget?: any; onClose?: () => void }) {
    const { currentNamespace, currentContext, contexts, namespaces } = useK8s();

    // Don't use '*' (All Namespaces) as a namespace - fall back to 'default'
    const effectiveNamespace = (currentNamespace && currentNamespace !== '*') ? currentNamespace : 'default';

    // Filter namespaces to exclude empty (All Namespaces) option
    const namespaceOptions = useMemo(() =>
        (namespaces || []).filter((ns: any) => ns !== ''),
    [namespaces]);

    const [source, setSource] = useState({
        context: '',
        kind: 'deployment',
        namespace: effectiveNamespace,
        name: '',
        ...initialSource
    });

    const [target, setTarget] = useState({
        context: '',
        kind: 'deployment',
        namespace: effectiveNamespace,
        name: '',
        ...initialTarget
    });

    const [result, setResult] = useState<Comparison | null>(null);
    const [editing, setEditing] = useState(true);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [managed, setManaged] = useState(false);
    const sequence = useRef(0);
    const sourceCtx = source.context || currentContext;
    const targetCtx = target.context || currentContext;
    const scope = (item: typeof source) => clusterKind(item.kind) ? '' : item.namespace;
    const identity = (item: typeof source) => [item.context || currentContext, scope(item) || 'Cluster', item.kind, item.name].join(' / ');

    function invalidate() {
        sequence.current++;
        setLoading(false);
        setResult(null);
        setError(null);
        setEditing(true);
    }
    useEffect(() => {
        invalidate();
        return () => { sequence.current++; };
    }, [currentContext]);

    async function compare(from = source, to = target, include = managed) {
        if (!from.name || !to.name || !currentContext) return;
        const ticket = ++sequence.current;
        setLoading(true);
        setError(null);
        setResult(null);
        try {
            const diff = await DiffResources(
                from.context || currentContext, scope(from), from.kind, from.name,
                to.context || currentContext, scope(to), to.kind, to.name,
                include ? ['metadata.annotations.kubectl.kubernetes.io/last-applied-configuration'] : []
            );
            if (ticket !== sequence.current) return;
            setResult(diff);
            setEditing(false);
        } catch (err) {
            if (ticket !== sequence.current) return;
            setError(String(err));
            setEditing(true);
        } finally {
            if (ticket === sequence.current) setLoading(false);
        }
    }

    // Keep the identities passed by an object shortcut, even when the two
    // objects live in different clusters or only the target has changed.
    useEffect(() => {
        if (!initialSource.name && !initialTarget.name && !initialSource.kind && !initialTarget.kind) return;
        const from = { ...source, ...initialSource }, to = { ...target, ...initialTarget };
        invalidate();
        setSource(from);
        setTarget(to);
        if (initialSource.name && initialTarget.name) void compare(from, to);
    }, [initialSource.context, initialSource.kind, initialSource.namespace, initialSource.name,
        initialTarget.context, initialTarget.kind, initialTarget.namespace, initialTarget.name]);

    return <div className="diagnostic-workspace">
        <header className="workspace-page-head">
            <h1><ArrowsRightLeftIcon className="h-5 w-5 text-blue-400"/>Resource Diff</h1>
            {result && <button onClick={() => setEditing(!editing)} aria-expanded={editing}>{editing ? 'Hide selectors' : 'Edit selection'}</button>}
            <button disabled={loading} onClick={() => {
                setSource(target);
                setTarget(source);
                if (result) void compare(target, source);
            }}>Swap</button>
            <button className="workspace-control primary" disabled={loading || !sourceCtx || !targetCtx || !source.name || !target.name}
                onClick={() => compare()}>{loading && <ArrowPathIcon className="h-4 w-4 animate-spin" />}{loading ? 'Comparing…' : 'Compare'}</button>
            {onClose && <button aria-label="Close comparison" onClick={onClose}><XMarkIcon className="h-4 w-4" /></button>}
        </header>
        {editing && <div className="grid grid-cols-1 md:grid-cols-2 gap-5 px-4 pt-3">
            <ResourceSelector id="source" label={`Source · ${sourceCtx || 'No context'}`} data={source}
                onChange={(next: typeof source) => { invalidate(); setSource(next); }} contexts={contexts} defaultNamespaces={namespaceOptions}/>
            <ResourceSelector id="target" label={`Target · ${targetCtx || 'No context'}`} data={target}
                onChange={(next: typeof target) => { invalidate(); setTarget(next); }} contexts={contexts} defaultNamespaces={namespaceOptions}/>
        </div>}
        <div className="diagnostic-tools">
            <label><input type="checkbox" checked={managed} disabled={loading} onChange={e => {
                setManaged(e.target.checked);
                if (result) void compare(source, target, e.target.checked);
            }}/>Include server-managed fields and status</label>
            <span className="text-gray-400">Last-applied configuration excluded</span>
            {[source.kind, target.kind].some(kind => kind.toLowerCase() === 'secret') && <b>Secret values and annotations masked</b>}
        </div>
        {error && <div role="alert" className="diagnostic-notices">{error}</div>}
        {result ? <DiffReview result={result} left={identity(source)} right={identity(target)} /> :
            <div className="flex items-center justify-center h-32 text-gray-500">{loading ? 'Comparing resources…' : 'Select two resources to compare'}</div>}
    </div>;
}
