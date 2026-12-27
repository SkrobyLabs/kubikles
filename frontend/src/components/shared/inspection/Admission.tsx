import React, { useState } from 'react';
import { ListEndpointSlices } from 'wailsjs/go/app/App';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated } from './related';
import { readNamed } from './readNamed';
import { slicesFor, endpointsByPort } from './network';
import { selectorSummary } from './policy';
import { ResultTable } from './ResultTable';

function destination(hook: any) {
    const service = hook.clientConfig?.service;
    return service ? `${service.namespace}/${service.name}:${service.port || 443}${service.path || ''}` :
        hook.clientConfig?.url || 'Unknown';
}

function Target({ hook }: { hook: any }) {
    const target = hook.clientConfig?.service;
    const key = destination(hook);
    const service = useRelated<any>('admission/' + key, !!target,
        () => readNamed({ kind: 'Service', name: target.name, namespace: target.namespace }));
    const slices = useRelated<any[]>('endpoints/' + key, !!service.value, () => ListEndpointSlices('', target.namespace));
    if (!target) return <p className="inspection-message">External URL · {key} · Reachability unverified</p>;
    const matches = service.value ? slicesFor(slices.value || [], service.value) : [];
    const port = service.value?.spec?.ports?.find((p: any) => p.port === (target.port || 443) && (!p.protocol || p.protocol === 'TCP'));
    const totals = port && endpointsByPort(matches, port);
    return <>
        <div className="inspection-line">
            <ObjectLink kind="Service" name={target.name} namespace={target.namespace} item={service.value}>{key}</ObjectLink>
            {totals && !slices.error && !slices.loading &&
                <span className={!totals.ready ? 'inspection-warning' : ''}>{totals.ready} / {totals.endpoints.length} ready · {totals.unknown} unknown</span>}
        </div>
        <ReadNotice state={service} resource="webhook service" />
        <ReadNotice state={slices} resource="endpoint slices" />
        {service.value && !port && <p className="inspection-message warning">No matching Service port.</p>}
        {port && !slices.error && !slices.loading && <>
            <p className="inspection-message">Endpoint readiness does not verify TLS or API server reachability.</p>
            <div className="inspection-line">
                {matches.map(slice => <ObjectLink key={slice.metadata.uid} kind="EndpointSlice" item={slice} />)}
            </div>
        </>}
    </>;
}

function useRules(configs: any[]) {
    const [term, filter] = useState('');
    const [blocking, toggle] = useState(false);
    const rows = configs.flatMap(config => (config.webhooks || []).flatMap((hook: any) =>
        (hook.rules?.length ? hook.rules : [{}]).map((rule: any) => ({
            config, hook, rule,
            resources: (rule.resources || []).join(', ') || '—',
            operations: (rule.operations || []).join(', ') || '—',
            groups: (rule.apiGroups || []).map((g: string) => g || 'core').join(', '),
            failure: hook.failurePolicy || 'Fail',
        }))));
    const filtered = rows.filter(row => (!blocking || row.failure === 'Fail') &&
        [row.hook.name, row.resources, row.groups, row.operations, row.config.metadata.name, destination(row.hook)]
            .join(' ').toLowerCase().includes(term.trim().toLowerCase()));
    return { rows: filtered, query: term + blocking, filters: <div className="inspection-line">
        <input type="search" className="data-field" value={term} aria-label="Filter admission rules" placeholder="Resource, operation or target"
            onChange={e => filter(e.target.value)} />
        <button className="workspace-control" aria-pressed={blocking} onClick={() => toggle(!blocking)}>Fail closed</button>
    </div> };
}

export function AdmissionRules({ read, mutating = false }: { read: () => Promise<any[]>; mutating?: boolean }) {
    const state = useRelated<any[]>('admission configuration', true, read);
    const { rows, filters, query } = useRules(state.value || []);
    return <section className="inspection-card">
        <h3>Configured {mutating ? 'mutations' : 'validations'}</h3>
        <p className="inspection-message">{mutating ? 'Configuration order cannot establish runtime invocation order.' :
            'Fail-closed webhooks can block matching writes when the target is unavailable.'}</p>
        {filters}
        <ReadNotice state={state} resource="webhook configurations" />
        {state.value && <ResultTable title="Admission rules" rows={rows} key={query}
            headers={['Webhook', 'Resource', 'Operations', 'Failure · timeout', 'Target', ...(mutating ? ['Reinvocation'] : [])]}
            render={(row, i) => <tr key={i}>
                <td><ObjectLink kind={mutating ? 'MutatingWebhookConfiguration' : 'ValidatingWebhookConfiguration'} item={row.config}>
                    {row.hook.name}
                </ObjectLink></td>
                <td className="wrap">{row.groups} / {row.resources}</td>
                <td className="wrap">{row.operations}</td>
                <td className={row.failure === 'Fail' ? 'inspection-warning' : ''}>{row.failure} · {row.hook.timeoutSeconds ?? 10}s</td>
                <td className="wrap">{destination(row.hook)}</td>
                {mutating && <td>{row.hook.reinvocationPolicy || 'Never'}</td>}
            </tr>} />}
    </section>;
}

function Hook({ hook, mutating, stale }: { hook: any; mutating: boolean; stale: boolean }) {
    const [open, setOpen] = useState(false);
    const failure = hook.failurePolicy || 'Fail';
    return <section className="inspection-card">
        <div className="inspection-line"><h3>{hook.name}</h3>
            <span className={failure === 'Fail' ? 'inspection-warning' : ''}>{failure} · {hook.timeoutSeconds ?? 10}s</span>
            {mutating && <span>Reinvocation · {hook.reinvocationPolicy || 'Never'}</span>}
        </div>
        <ResultTable title={hook.name + ' rules'} rows={hook.rules || []} headers={['Group · versions', 'Resources', 'Operations', 'Scope']}
            render={(r: any, i) => <tr key={i}>
                <td className="wrap">{r.apiGroups?.map((g: string) => g || 'core').join(', ')} · {r.apiVersions?.join(', ')}</td>
                <td className="wrap">{r.resources?.join(', ')}</td><td className="wrap">{r.operations?.join(', ')}</td>
                <td>{r.scope || '*'}</td>
            </tr>} />
        <p className="inspection-message">Match · {hook.matchPolicy || 'Equivalent'} · Side effects · {hook.sideEffects || 'Unknown'}</p>
        <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
            <summary className="inspection-summary">Selectors and target · {destination(hook)}</summary>
            <p className="inspection-message">Namespaces · {selectorSummary(hook.namespaceSelector, 'All', 'All')}</p>
            <p className="inspection-message">Objects · {selectorSummary(hook.objectSelector, 'All', 'All')}</p>
            {hook.matchConditions?.map((c: any) => <p className="inspection-message" key={c.name}>{c.name} · <code>{c.expression}</code></p>)}
            {open && !stale && <Target hook={hook} />}
        </details>
    </section>;
}

export function AdmissionDetails({ webhooks, stale, mutating = false }: { webhooks: any[]; stale: boolean; mutating?: boolean }) {
    return <>
        <p className="inspection-message">Webhooks · {webhooks.length}{mutating && ' · Runtime order unknown'}</p>
        {webhooks.map((hook, i) => <Hook key={hook.name || i} hook={hook} stale={stale} mutating={mutating} />)}
    </>;
}
