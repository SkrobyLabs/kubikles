import React, { useMemo } from 'react';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import ResourceList from '~/components/shared/ResourceList';
import { useStableCallbacks } from '~/hooks/useStableCallbacks';
import MenuBound from '~/components/shared/MenuBound';
import BulkActionModal from '~/components/shared/BulkActionModal';
import IngressActionsMenu from './IngressActionsMenu';
import { useIngresses } from '~/hooks/resources';
import { useIngressActions } from './useIngressActions';
import { useK8s } from '~/context';
import { usePlugins } from '~/plugins/PluginHost';
import { PluginBoundary } from '~/plugins/PluginBoundary';
import { useSelection } from '~/hooks/useSelection';
import { useBulkActions } from '~/hooks/useBulkActions';
import { DeleteIngress, GetIngressYaml } from 'wailsjs/go/app/App';
import { formatAge } from '~/utils/formatting';
import { CopyableLabel } from '~/components/shared/DetailComponents';
import { ingressSemantics, ingressStatus, ingressClass, ingressHosts, ingressAddress, ingressPaths } from './semantics';
import { defaultViewColumns } from '~/lib/views/viewColumns';
import { buildIngressViewColumns, INGRESS_HIDDEN_BY_DEFAULT, INGRESS_PINNED_COLUMNS } from './viewColumns';
import { useWithFullObject } from '~/hooks/useViewObject';

const INGRESS_INITIAL_SORT = { key: 'age', direction: 'desc' };
const INGRESS_VIEW_OPTIONS = { sort: INGRESS_INITIAL_SORT, columns: defaultViewColumns('ingresses', INGRESS_HIDDEN_BY_DEFAULT) };
const NO_DATA: any[] = [];

export default function IngressList({ isVisible }: { isVisible: boolean }) {
    const Controls = usePlugins().active.find(plugin => plugin.id === 'ingress-forwarding')?.IngressForwardControls;
    const { currentContext, selectedNamespaces, setSelectedNamespaces, namespaces } = useK8s();
    const { ingresses, loading, loadState, view } = useIngresses(currentContext, selectedNamespaces, isVisible, INGRESS_VIEW_OPTIONS) as any;
    const { handleShowDetails, handleEditYaml, handleShowDependencies } = useStableCallbacks(useIngressActions());
    const selection = useSelection();
    const withObject = useWithFullObject(view ?? null);
    // Details need the object itself; windowed rows only carry identity and cells.
    const showDetails = useMemo(() => withObject(handleShowDetails), [withObject, handleShowDetails]);

    const {
        bulkModalProps,
        openBulkDelete,
        exportYaml,
    } = useBulkActions({
        resourceLabel: 'Ingress',
        resourceType: 'ingresses',
        isNamespaced: true,
        deleteApi: DeleteIngress,
        getYamlApi: GetIngressYaml,

    });

    const columns = useMemo(() => [
        { key: 'name', label: 'Name', render: (item: any) => item.metadata?.name, getValue: ingressSemantics.name.getValue },
        { key: 'namespace', label: 'Namespace', render: (item: any) => item.metadata?.namespace, getValue: ingressSemantics.namespace.getValue },
        {
            key: 'status',
            label: 'Status',
            render: (item: any) => {
                const { status, color } = ingressStatus(item);
                return <span className={color}>{status}</span>;
            },
            getValue: ingressSemantics.status.getValue
        },
        { key: 'class', label: 'Class', render: (item: any) => ingressClass(item), getValue: ingressSemantics.class.getValue },
        { key: 'hosts', label: 'Hosts', render: (item: any) => {
            const rules = item.spec?.rules || [];
            const hosts = rules.map((r: any) => r.host).filter(Boolean);
            if (hosts.length === 0) return '*';
            return <span className="flex flex-wrap gap-1">{hosts.map((h: string) => <CopyableLabel key={h} value={h} />)}</span>;
        }, getValue: ingressSemantics.hosts.getValue },
        { key: 'address', label: 'Address', render: (item: any) => ingressAddress(item), getValue: ingressSemantics.address.getValue },
        { key: 'age', label: 'Age', render: (item: any) => formatAge(item.metadata?.creationTimestamp), getValue: ingressSemantics.age.getValue },
        // Hidden by default columns
        {
            key: 'paths',
            label: 'Paths',
            defaultHidden: true,
            render: (item: any) => ingressPaths(item),
            getValue: ingressSemantics.paths.getValue,
        },
        {
            key: 'tls',
            label: 'TLS',
            defaultHidden: true,
            render: (item: any) => {
                const tls = item.spec?.tls || [];
                if (tls.length === 0) return <span className="text-gray-500">No</span>;
                return <span className="text-green-400">Yes ({tls.length})</span>;
            },
            getValue: ingressSemantics.tls.getValue,
        },
        {
            key: 'defaultBackend',
            label: 'Default Backend',
            defaultHidden: true,
            render: (item: any) => {
                const backend = item.spec?.defaultBackend;
                if (!backend) return <span className="text-gray-500">-</span>;
                const svc = backend.service;
                if (svc) return `${svc.name}:${svc.port?.number || svc.port?.name}`;
                return '-';
            },
            getValue: ingressSemantics.defaultBackend.getValue,
        },
        {
            key: 'rules',
            label: 'Rules',
            defaultHidden: true,
            render: (item: any) => (item.spec?.rules || []).length,
            getValue: ingressSemantics.rules.getValue,
        },
        {
            key: 'actions',
            label: <EllipsisVerticalIcon className="h-5 w-5" />,
            align: 'center',
            render: (item: any) => (
                <MenuBound
                    as={IngressActionsMenu}
                    menuId={`ingress-${item.metadata.uid}`}
                    ingress={item}
                    onEditYaml={handleEditYaml}
                    onShowDependencies={handleShowDependencies}
                    onDelete={(ingress: any) => openBulkDelete([ingress])}
                />
            ),
            getValue: () => '',
            isColumnSelector: true,
            disableSort: true
        }
    ], [handleEditYaml, handleShowDependencies, openBulkDelete]);

    const viewColumns = useMemo(
        () => buildIngressViewColumns({
            onEditYaml: handleEditYaml,
            onShowDependencies: handleShowDependencies,
            onDelete: item => openBulkDelete([item]),
        }),
        [handleEditYaml, handleShowDependencies, openBulkDelete]);

    return (
        <div className="flex flex-col h-full">
            {Controls && (
                <PluginBoundary name="Ingress Forwarding">
                    <React.Suspense fallback={null}>
                        <Controls />
                    </React.Suspense>
                </PluginBoundary>
            )}

            {/* Resource List */}
            <div className="flex-1 min-h-0">
                <ResourceList loadState={loadState}
                    title="Ingresses"
                    columns={view ? viewColumns : columns}
                    source={view ?? null}
                    viewPinnedColumns={INGRESS_PINNED_COLUMNS}
                    data={view ? NO_DATA : ingresses}
                    isLoading={loading}
                    namespaces={namespaces}
                    currentNamespace={selectedNamespaces}
                    onNamespaceChange={setSelectedNamespaces}
                    showNamespaceSelector={true}
                    multiSelectNamespaces={true}
                    initialSort={INGRESS_INITIAL_SORT}
                    resourceType="ingresses"
                    onRowClick={view ? showDetails : handleShowDetails}
                    selectable={true}
                    selection={selection}
                    onBulkDelete={openBulkDelete}
                />
            </div>
            <BulkActionModal
                {...bulkModalProps}
                action="delete"
                actionLabel="Delete"
                onExportYaml={exportYaml}
            />
        </div>
    );
}
