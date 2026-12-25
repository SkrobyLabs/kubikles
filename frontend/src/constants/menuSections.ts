export interface MenuSectionDef {
    id: string;
    title: string;
    items: string[];
}

export const DEFAULT_MENU_SECTIONS: MenuSectionDef[] = [
    {
        id: 'metrics',
        title: 'Metrics',
        items: ['metrics-overview', 'metrics-settings'],
    },
    {
        id: 'cluster',
        title: 'Cluster',
        items: ['nodes', 'namespaces', 'events', 'priorityclasses'],
    },
    {
        id: 'workloads',
        title: 'Workloads',
        items: ['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'jobs', 'cronjobs'],
    },
    {
        id: 'config',
        title: 'Config',
        items: ['configmaps', 'secrets', 'hpas', 'pdbs', 'resourcequotas', 'limitranges', 'leases'],
    },
    {
        id: 'network',
        title: 'Network',
        items: ['services', 'endpoints', 'endpointslices', 'ingresses', 'ingressclasses', 'networkpolicies', 'portforwards', 'ingressforwards'],
    },
    {
        id: 'storage',
        title: 'Storage',
        items: ['pvcs', 'pvs', 'storageclasses', 'csidrivers', 'csinodes'],
    },
    {
        id: 'helm',
        title: 'Helm',
        items: ['helmreleases', 'helmrepos'],
    },
    {
        id: 'access-control',
        title: 'Access Control',
        items: ['serviceaccounts', 'roles', 'clusterroles', 'rolebindings', 'clusterrolebindings'],
    },
    {
        id: 'admission-control',
        title: 'Admission Control',
        items: ['validatingwebhooks', 'mutatingwebhooks'],
    },
    {
        id: 'custom-resources',
        title: 'Custom Resources',
        items: ['crds'],
    },
    {
        id: 'diagnostics',
        title: 'Diagnostics',
        items: ['flow-timeline', 'multi-log-viewer', 'resource-diff', 'rbac-checker', 'issue-detector', 'scratchpad', 'embedded-browser'],
    },
];
