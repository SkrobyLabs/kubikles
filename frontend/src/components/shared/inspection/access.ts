export type Identity = { kind: string; name: string; namespace?: string };

export function bindingSubjects(binding: any): Identity[] {
    return (binding.subjects || []).map((s: any) => ({
        kind: s.kind, name: s.name,
        namespace: s.kind === 'ServiceAccount' ? s.namespace || binding.metadata?.namespace : undefined,
    }));
}

export function accountBinding(binding: any, account: Identity) {
    const fullName = 'system:serviceaccount:' + account.namespace + ':' + account.name;
    return bindingSubjects(binding).find(s => {
        if (s.kind === 'ServiceAccount') return s.namespace === account.namespace && s.name === account.name;
        if (s.kind === 'User') return s.name === fullName;
        return s.kind === 'Group' && ['system:serviceaccounts', 'system:serviceaccounts:' + account.namespace, 'system:authenticated'].includes(s.name);
    });
}

export function referencesRole(binding: any, kind: string, role: any) {
    const ref = binding.roleRef;
    return ref?.kind === kind && ref?.name === role.metadata.name &&
        (kind === 'ClusterRole' || binding.metadata?.namespace === role.metadata.namespace);
}

export function tokenSetting(pod: any, account: any) {
    const explicit = pod?.spec?.automountServiceAccountToken;
    const inherited = account.automountServiceAccountToken;
    const value = explicit ?? inherited ?? true;
    const source = explicit != null ? 'Pod' : inherited != null ? 'Account' : 'Default';
    return (value ? 'Enabled' : 'Disabled') + ' · ' + source;
}

export function ruleMatrix(rules: any[]) {
    const entries = new Map<string, Map<string, number[]>>();
    const verbs = new Set<string>();
    for (const [index, rule] of rules.entries()) {
        const resources = [...(rule.resources || []), ...(rule.nonResourceURLs || []).map((url: string) => 'URL ' + url)];
        for (const resource of resources) {
            const columns = entries.get(resource) || new Map<string, number[]>();
            for (const verb of rule.verbs || []) {
                const numbers = columns.get(verb) || [];
                numbers.push(index);
                columns.set(verb, numbers);
                verbs.add(verb);
            }
            entries.set(resource, columns);
        }
    }
    return {
        verbs: [...verbs].sort(),
        rows: Array.from(entries, ([resource, columns]) => ({ resource, columns })).sort((a, b) => a.resource.localeCompare(b.resource)),
    };
}

export function wildcardRule(rule: any) {
    return [rule.apiGroups, rule.resources, rule.verbs, rule.nonResourceURLs].some(group => group?.some((part: string) => part.includes('*')));
}
