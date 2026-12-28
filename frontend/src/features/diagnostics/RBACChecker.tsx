import React, { useEffect, useRef, useState } from 'react';
import { CheckRBACAccess, ListRoleBindings, ListClusterRoleBindings, ListServiceAccounts } from 'wailsjs/go/app/App';
import { useK8s } from '~/context';
import { ObjectLink } from '~/components/shared/inspection/ObjectLink';
import { bindingSubjects } from '~/components/shared/inspection/access';
import { useRelated, ReadNotice } from '~/components/shared/inspection/related';
import { CogIcon, UserGroupIcon, UserIcon } from '@heroicons/react/24/outline';

const SUBJECT_KINDS = [
    { value: 'ServiceAccount', label: 'ServiceAccount', icon: CogIcon },
    { value: 'User', label: 'User', icon: UserIcon },
    { value: 'Group', label: 'Group', icon: UserGroupIcon }
];

const COMMON_VERBS = ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete', 'deletecollection'];

const COMMON_RESOURCES = [
    { value: 'pods', label: 'pods', group: '' },
    { value: 'pods/log', label: 'pods/log', group: '' },
    { value: 'pods/exec', label: 'pods/exec', group: '' },
    { value: 'pods/portforward', label: 'pods/portforward', group: '' },
    { value: 'deployments', label: 'deployments', group: 'apps' },
    { value: 'statefulsets', label: 'statefulsets', group: 'apps' },
    { value: 'daemonsets', label: 'daemonsets', group: 'apps' },
    { value: 'replicasets', label: 'replicasets', group: 'apps' },
    { value: 'services', label: 'services', group: '' },
    { value: 'configmaps', label: 'configmaps', group: '' },
    { value: 'secrets', label: 'secrets', group: '' },
    { value: 'persistentvolumeclaims', label: 'persistentvolumeclaims', group: '' },
    { value: 'jobs', label: 'jobs', group: 'batch' },
    { value: 'cronjobs', label: 'cronjobs', group: 'batch' },
    { value: 'ingresses', label: 'ingresses', group: 'networking.k8s.io' },
    { value: 'networkpolicies', label: 'networkpolicies', group: 'networking.k8s.io' },
    { value: 'roles', label: 'roles', group: 'rbac.authorization.k8s.io' },
    { value: 'rolebindings', label: 'rolebindings', group: 'rbac.authorization.k8s.io' },
    { value: 'clusterroles', label: 'clusterroles', group: 'rbac.authorization.k8s.io' },
    { value: 'clusterrolebindings', label: 'clusterrolebindings', group: 'rbac.authorization.k8s.io' }
];

function IdentitySuggestions({ kind, ns, target, active }: { kind: string; ns: string; target: string; active: boolean }) {
    const account = kind === 'ServiceAccount';
    const accounts = useRelated<any[]>(ns, active && account && !!ns, () => ListServiceAccounts('', ns));
    const bindings = useRelated<any[]>(target, active && !account && !!target, () => ListRoleBindings('', target));
    const cluster = useRelated<any[]>('identities', active && !account, () => ListClusterRoleBindings(''));
    const names: string[] = account ? (accounts.value || []).map(item => item.metadata.name) :
        [...bindings.value || [], ...cluster.value || []].flatMap(bindingSubjects).filter(s => s.kind === kind).map(s => s.name);
    return <>
        <datalist id="rbac-identities">{[...new Set(names)].sort().map(name => <option key={name} value={name} />)}</datalist>
        <ReadNotice state={accounts} resource="account suggestions" />
        <ReadNotice state={bindings} resource="namespace suggestions" />
        <ReadNotice state={cluster} resource="cluster suggestions" />
    </>;
}

export default function RBACChecker({ initialSubject = {}, initialAction = {}, onClose }: any) {
    const { currentNamespace, namespaces, currentContext } = useK8s();
    const defaultNS = currentNamespace && currentNamespace !== '*' ? currentNamespace : 'default';
    const [kind, setKind] = useState(initialSubject.kind || 'ServiceAccount');
    const [name, setName] = useState(initialSubject.name || '');
    const [home, setHome] = useState(initialSubject.namespace || defaultNS);
    const [verb, setVerb] = useState(initialAction.verb || 'get');
    const [resource, setResource] = useState(initialAction.resource || 'pods');
    const [object, setObject] = useState(initialAction.resourceName || '');
    const [target, setTarget] = useState(initialAction.namespace ?? defaultNS);
    const [group, setGroup] = useState(initialAction.apiGroup ?? COMMON_RESOURCES.find(r => r.value === resource)?.group ?? '');
    const [suggest, setSuggest] = useState(false);
    const [response, setResponse] = useState<{ key: string; data: any; at: Date }>();
    const [pending, setPending] = useState(false);
    const account = kind === 'ServiceAccount';
    const subjectNS = account ? home.trim() : '';
    const scope = target.trim();
    const subject = name.trim();
    const query = { kind, subject, subjectNS, verb: verb.trim(), resource: resource.trim(), object: object.trim(), scope, group: group.trim() };
    const key = JSON.stringify([currentContext, query]);
    const version = useRef(0);
    useEffect(() => {
        ++version.current;
        setResponse(undefined);
        setPending(false);
        return () => { ++version.current; };
    }, [key]);
    const result = response?.key === key && response.data;
    const unknown = result?.indeterminate || /^Failed to check access/i.test(result?.reason || '');
    const action = [verb, resource, object, group && '(' + group + ')'].filter(Boolean).join(' ');
    const valid = !!currentContext && subject && (!account || subjectNS) && resource.trim() && verb.trim();
    const submit = async () => {
        if (!valid || pending) return;
        const request = ++version.current;
        setPending(true);
        setResponse(undefined);
        try {
            const data = await CheckRBACAccess(query.kind, query.subject, query.subjectNS, query.verb,
                query.resource, query.object, query.scope, query.group);
            if (version.current === request) setResponse({ key, at: new Date(), data: data || { indeterminate: true, reason: 'No response.' } });
        } catch (error: any) {
            if (version.current === request) setResponse({ key, at: new Date(),
                data: { indeterminate: true, reason: error?.message || String(error) } });
        } finally {
            if (version.current === request) setPending(false);
        }
    };
    return <div className="object-details h-full flex flex-col bg-background">
        <header className="workspace-page-head"><h1>RBAC Checker</h1><span className="text-xs">{currentContext}</span>
            {onClose && <button onClick={onClose}>Close</button>}
        </header>
        <div className="access-review flex-1 min-h-0 overflow-auto p-4">
            <form onSubmit={event => { event.preventDefault(); void submit(); }}>
                <section className="inspection-card">
                    <div className="inspection-line"><h3>Identity</h3></div>
                    <div className="workspace-segment">
                        {SUBJECT_KINDS.map(s => <button type="button" key={s.value} aria-pressed={kind === s.value}
                            onClick={() => { setKind(s.value); setName(''); }}><s.icon className="w-4 h-4" />{s.label}</button>)}
                    </div>
                    <div className="access-fields">
                        {account && <label>Account namespace
                            <input className="data-field" list="rbac-namespaces" value={home} onChange={e => setHome(e.target.value)} required />
                        </label>}
                        <label>Subject name
                            <input className="data-field" list="rbac-identities" value={name} required autoComplete="off"
                                placeholder={account ? 'default' : 'Name'} onFocus={() => setSuggest(true)} onChange={e => setName(e.target.value)} />
                        </label>
                    </div>
                    <IdentitySuggestions kind={kind} ns={subjectNS} target={scope} active={suggest} />
                </section>
                <section className="inspection-card">
                    <div className="inspection-line"><h3>Requested action</h3></div>
                    <datalist id="rbac-verbs">{COMMON_VERBS.map(v => <option key={v} value={v} />)}</datalist>
                    <datalist id="rbac-resources">{COMMON_RESOURCES.map(r => <option key={r.value} value={r.value} label={r.group || 'core'} />)}</datalist>
                    <datalist id="rbac-namespaces">{namespaces.map(n => <option key={n} value={n} />)}</datalist>
                    <div className="access-fields">
                        <label>Verb<input className="data-field" required list="rbac-verbs" value={verb} onChange={e => setVerb(e.target.value)} /></label>
                        <label>Resource
                            <input className="data-field" required list="rbac-resources" value={resource} onChange={e => {
                                const next = e.target.value;
                                setResource(next);
                                const common = COMMON_RESOURCES.find(r => r.value === next);
                                if (common) setGroup(common.group);
                            }} />
                        </label>
                        <label>API group<input className="data-field" value={group} placeholder="Core" onChange={e => setGroup(e.target.value)} /></label>
                        <label>Resource name<input className="data-field" value={object} placeholder="Optional" onChange={e => setObject(e.target.value)} /></label>
                        <label>Target namespace<input className="data-field" list="rbac-namespaces" value={target} placeholder="Cluster scope"
                            onChange={e => setTarget(e.target.value)} /></label>
                        <button type="button" className="workspace-control" aria-pressed={!scope} onClick={() => setTarget(scope ? '' : defaultNS)}>Cluster scope</button>
                    </div>
                    <button type="submit" className="workspace-control primary" disabled={pending || !valid}>{pending ? 'Checking…' : 'Check permission'}</button>
                </section>
            </form>
            <section className="inspection-card" aria-live="polite">
                <h3>Authorization response</h3>
                <p className="inspection-message">{kind} · {subjectNS && subjectNS + '/'}{subject || 'Choose identity'}</p>
                <p className="inspection-message">{action} · {scope || 'Cluster scope'}</p>
                {!result && <p className="inspection-message">{pending ? 'Waiting for the API server…' : 'No decision for this request yet.'}</p>}
                {result && <>
                    <div className="inspection-line">
                        <strong className={unknown ? 'inspection-warning' : result.allowed ? 'inspection-good' : 'inspection-danger'}>
                            {unknown ? 'Indeterminate' : result.allowed ? 'Access Allowed' : 'Access Denied'}
                        </strong>
                        <time>{response?.at.toLocaleTimeString()}</time>
                    </div>
                    <p className="text-sm">{result.reason}</p>
                    <div className="inspection-line mt-4"><h3>Visible bindings and rules</h3></div>
                    <p className="inspection-message">The explanation uses visible direct bindings and can be incomplete. The API server decides the request.</p>
                    {(result.chain || []).map((link: any, index: number) => <div key={index} className="border-t border-border py-2 text-xs">
                        {link.kind} · <ObjectLink kind={link.kind} name={link.name} namespace={link.namespace} />
                        <span className="ml-2">{link.namespace || 'Cluster'} · {link.grants ? 'Rule matches' : 'No rule match shown'}</span>
                        <p className="inspection-message">{link.rule}</p>
                    </div>)}
                </>}
            </section>
        </div>
    </div>;
}
