import React, { useState } from 'react';
import { ListClusterRoles, ListClusterRoleBindings, ListRoleBindings, ListPods } from 'wailsjs/go/app/App';
import { useK8s, useUI } from '~/context';
import { usePluginPages } from '~/plugins/pages';
import { accountBinding, bindingSubjects, referencesRole, ruleMatrix, tokenSetting, wildcardRule, type Identity } from './access';
import { labelsMatch } from './placement';
import { selectorSummary } from './policy';
import { readNamed } from './readNamed';
import { ObjectLink } from './ObjectLink';
import { ReadNotice, useRelated } from './related';
import { ResultTable } from './ResultTable';

type Group = { read: () => Promise<any[]> };

function CheckIdentity({ subject, namespace }: { subject: Identity; namespace?: string }) {
    const { available } = usePluginPages();
    const { openDiagnostic } = useUI();
    if (!available('rbac-checker') || !subject.name || (subject.kind === 'ServiceAccount' && !subject.namespace)) return null;
    return <button className="workspace-control" onClick={() => openDiagnostic('rbac-checker', {
        initialSubject: subject, initialAction: { namespace: namespace ?? '' },
    })}>Check access</button>;
}

function IdentityLink({ subject }: { subject: Identity }) {
    return subject.kind === 'ServiceAccount' && subject.namespace ?
        <ObjectLink kind="ServiceAccount" name={subject.name} namespace={subject.namespace}>{subject.namespace}/{subject.name}</ObjectLink> :
        <span>{subject.name}</span>;
}

function PolicyGrid({ role }: { role: any }) {
    const rules: any[] = role.rules || [];
    const matrix = ruleMatrix(rules);
    const [active, select] = useState<{ resource: string; verb: string }>();
    const selected = active && matrix.rows.find(row => row.resource === active.resource)?.columns.get(active.verb);
    return <>
        <div className="inspection-line">
            <h3>Resources and verbs</h3>
            {rules.some(wildcardRule) && <span className="inspection-warning">Wildcard rules · {rules.filter(wildcardRule).length}</span>}
        </div>
        <p className="inspection-message">Select a rule count for API groups and name restrictions. Wildcards are shown as written.</p>
        <ResultTable rows={matrix.rows} title="Resource and verb rules" headers={['Resource', ...matrix.verbs]} empty="No declared rules."
            render={({ resource, columns }) => <tr key={resource}>
                <th className={resource.includes('*') ? 'inspection-warning' : ''} scope="row">{resource}</th>
                {matrix.verbs.map(verb => {
                    const entries = columns.get(verb);
                    return <td key={verb}>{entries ? <button className="workspace-control"
                        aria-pressed={active?.resource === resource && active.verb === verb}
                        aria-label={verb + ' ' + resource + ' · ' + entries.length + (entries.length === 1 ? ' rule' : ' rules')} onClick={() => select({ resource, verb })}>
                        {entries.some(i => wildcardRule(rules[i])) && <span className="inspection-warning">✳</span>}{entries.length}
                    </button> : '—'}</td>;
                })}
            </tr>} />
        {selected && active && <div className="mt-2" aria-live="polite">
            <h3>{active.verb} · {active.resource}</h3>
            {selected.map(i => {
                const rule = rules[i];
                return <div className="inspection-message" key={i}>
                    <strong>Rule {i + 1}</strong>
                    {!!rule.apiGroups?.length && <p>API groups · {rule.apiGroups.map((g: string) => g || 'core').join(', ')}</p>}
                    <p>Resource names · {rule.resourceNames?.join(', ') || 'Unrestricted'}</p>
                    <p>{(rule.resources || rule.nonResourceURLs)?.join(', ')} · {rule.verbs?.join(', ')}</p>
                </div>;
            })}
        </div>}
    </>;
}

export function RolesByRule({ read }: Group) {
    const roles = useRelated<any[]>('filtered roles', true, read);
    const [wild, filter] = useState(false);
    const items = (roles.value || []).filter(role => !wild || role.rules?.some(wildcardRule));
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Declared grants</h3>
            <button className="workspace-control" aria-pressed={wild} onClick={() => filter(!wild)}>Wildcards only</button>
        </div>
        <ReadNotice state={roles} resource="roles" />
        {roles.value && <ResultTable rows={items} headers={['Role', 'Scope', 'Rules', 'With wildcard', 'Aggregation selectors']} title="Rule coverage"
            render={role => <tr key={role.metadata.uid}>
                <td><ObjectLink kind={role.metadata.namespace ? 'Role' : 'ClusterRole'} item={role} /></td>
                <td>{role.metadata.namespace || 'Cluster'}</td><td>{role.rules?.length || 0}</td>
                <td className={role.rules?.some(wildcardRule) ? 'inspection-warning' : ''}>{role.rules?.filter(wildcardRule).length || 0}</td>
                <td>{role.aggregationRule?.clusterRoleSelectors?.length || 0}</td>
            </tr>} />}
    </section>;
}

export function SubjectsByBinding({ read }: Group) {
    const list = useRelated<any[]>('filtered bindings', true, read);
    const [home, setHome] = useState('');
    const [term, setTerm] = useState('');
    const rows = (list.value || []).flatMap(binding => bindingSubjects(binding).map(subject => ({ binding, subject })));
    const visible = rows.filter(({ subject }) => (!home || subject.namespace === home) && subject.name.toLowerCase().includes(term.trim().toLowerCase()));
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Bound identities</h3>
            <select aria-label="Account namespace" className="data-field" value={home} onChange={e => setHome(e.target.value)}>
                <option value="">All identities</option>
                {[...new Set(rows.map(r => r.subject.namespace).filter(Boolean))].sort().map(ns => <option value={ns} key={ns}>{ns}</option>)}
            </select>
            <input type="search" aria-label="Filter subjects" placeholder="Filter subjects" className="data-field" value={term} onChange={e => setTerm(e.target.value)} />
        </div>
        <ReadNotice state={list} resource="bindings" />
        {list.value && <ResultTable rows={visible} title="Bound identities" key={home + term}
            headers={['Subject', 'Binding scope', 'Binding', 'Role', 'Access']}
            render={({ binding, subject }, i) => {
                const ns = binding.metadata.namespace;
                return <tr key={i}>
                    <td><span className="inspection-message">{subject.kind}</span><br /><IdentityLink subject={subject} /></td>
                    <td>{ns || 'Cluster'}</td><td><ObjectLink kind={ns ? 'RoleBinding' : 'ClusterRoleBinding'} item={binding} /></td>
                    <td>{binding.roleRef?.name}</td><td><CheckIdentity subject={subject} namespace={ns} /></td>
                </tr>;
            }} />}
    </section>;
}

function Bindings({ role, account }: { role?: any; account?: Identity }) {
    const { selectedNamespaces } = useK8s();
    const namespace = role?.metadata?.namespace;
    const scope = namespace ? [namespace] : selectedNamespaces.includes('*') ? [''] : selectedNamespaces;
    const namespaced = useRelated(JSON.stringify(scope), true, async () => Promise.all(scope.map(async ns => {
        try { return { ns, items: await ListRoleBindings('', ns) || [] }; }
        catch (e) { return { ns, error: String(e), items: [] }; }
    })));
    const cluster = useRelated<any[]>('cluster bindings', !namespace, () => ListClusterRoleBindings(''));
    const render = (items: any[], title: string) => <ResultTable rows={items.filter(binding => account ? accountBinding(binding, account) :
        referencesRole(binding, namespace ? 'Role' : 'ClusterRole', role))} title={title} empty="No visible matches in this scope."
        headers={['Binding', 'Grant scope', account ? 'Matched identity' : 'Subjects', 'Role']}
        render={item => {
            const ns = item.metadata.namespace;
            const matches = account ? [accountBinding(item, account)!] : bindingSubjects(item);
            return <tr key={item.metadata.uid}>
                <td><ObjectLink kind={ns ? 'RoleBinding' : 'ClusterRoleBinding'} item={item} /></td>
                <td>{ns || 'Cluster'}</td>
                <td className="wrap">{matches.map((s, i) => <p key={i}>{s.kind} · <IdentityLink subject={s} /></p>)}</td>
                <td><ObjectLink kind={item.roleRef.kind} name={item.roleRef.name} namespace={item.roleRef.kind === 'Role' ? ns : undefined} /></td>
            </tr>;
        }} />;
    return <section className="inspection-card">
        <h3>Namespace bindings</h3>
        <p className="inspection-message">{scope[0] === '' ? 'All visible namespaces' : scope.join(', ') || 'No namespaces selected'}</p>
        <ReadNotice state={namespaced} resource="role bindings" />
        {namespaced.value?.filter(r => r.error).map(r => <p key={r.ns} className="inspection-message warning">{r.ns || 'All namespaces'} · {r.error}</p>)}
        {namespaced.value?.some(r => !r.error) && render(namespaced.value.flatMap(r => r.items), 'Namespace bindings')}
        {!namespace && <>
            <h3 className="mt-3">Cluster bindings</h3>
            <ReadNotice state={cluster} resource="cluster role bindings" />
            {!cluster.error && !cluster.loading && render(cluster.value || [], 'Cluster bindings')}
        </>}
        <p className="inspection-message">Bindings explain declared grants. A full access decision requires an authorization review.</p>
    </section>;
}

export function RoleGrants({ role }: { role: any }) {
    const selectors: any[] = role.aggregationRule?.clusterRoleSelectors || [];
    const cluster = useRelated<any[]>('aggregation', selectors.length > 0, () => ListClusterRoles(''));
    return <>
        <section className="inspection-card"><PolicyGrid role={role} /></section>
        {selectors.length > 0 && <section className="inspection-card">
            <h3>Aggregation sources</h3>
            <ReadNotice state={cluster} resource="cluster roles" />
            {cluster.value && selectors.map((selector, i) => {
                const sources = cluster.value!.filter(r => r.metadata.name !== role.metadata.name && labelsMatch(r.metadata.labels, selector));
                return <details key={i}><summary className="inspection-summary">{selectorSummary(selector, 'No selector', 'All cluster roles')} · {sources.length}</summary>
                    {sources.map(source => <p key={source.metadata.uid}><ObjectLink kind="ClusterRole" item={source} /></p>)}
                </details>;
            })}
        </section>}
        <Bindings role={role} />
    </>;
}

export function BindingScope({ binding }: { binding: any }) {
    const { roleRef: ref, metadata } = binding;
    const namespace = metadata.namespace;
    const subjects = bindingSubjects(binding);
    const [index, choose] = useState(0);
    const subject = subjects[index];
    const target = { kind: ref.kind, name: ref.name, namespace: ref.kind === 'Role' ? namespace : undefined };
    const role = useRelated<any>(JSON.stringify(target), ['Role', 'ClusterRole'].includes(ref.kind), () => readNamed(target));
    return <section className="inspection-card">
        <div className="inspection-line">
            <h3>Grant scope · {namespace || 'Cluster'}</h3>
            <span>{ref.kind} · <ObjectLink {...target} item={role.value} /></span>
        </div>
        {subject && <div className="inspection-line">
            <button className="workspace-control" disabled={!index} onClick={() => choose(index - 1)}>Previous</button>
            <span>{index + 1} / {subjects.length}</span>
            <button className="workspace-control" disabled={index + 1 >= subjects.length} onClick={() => choose(index + 1)}>Next</button>
            <span>{subject.kind} · <IdentityLink subject={subject} /></span>
            <CheckIdentity subject={subject} namespace={namespace} />
        </div>}
        <ReadNotice state={role} resource={'referenced ' + ref.kind} />
        {role.value && <PolicyGrid key={role.value.metadata.uid} role={role.value} />}
    </section>;
}

export function AccountUsage({ account }: { account: any }) {
    const { name, namespace } = account.metadata;
    const subject = { kind: 'ServiceAccount', name, namespace };
    const pods = useRelated<any[]>('account pods/' + namespace, !!namespace, () => ListPods('', namespace));
    const using = (pods.value || []).filter(pod => pod.metadata.namespace === namespace && (pod.spec?.serviceAccountName || 'default') === name);
    return <>
        <section className="inspection-card">
            <div className="inspection-line"><h3>Workload identity</h3><CheckIdentity subject={subject} namespace={namespace} /></div>
            <p className="inspection-message">Automatic token mounting · {tokenSetting(undefined, account)}</p>
            <ReadNotice state={pods} resource="pods" />
            {!pods.error && !pods.loading && <ResultTable rows={using} title="Account pods" headers={['Pod', 'Phase', 'Automount · source']}
                empty="No visible pods in this namespace use the account."
                render={pod => <tr key={pod.metadata.uid}>
                    <td><ObjectLink kind="Pod" item={pod} /></td><td>{pod.status?.phase || 'Unknown'}</td><td>{tokenSetting(pod, account)}</td>
                </tr>} />}
        </section>
        <Bindings account={subject} />
    </>;
}
