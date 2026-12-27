import React, { useMemo, useState } from 'react';
import ResourceList from '~/components/shared/ResourceList';
import { useStableCallbacks } from '~/hooks/useStableCallbacks';
import MenuBound from '~/components/shared/MenuBound';
import BulkActionModal from '~/components/shared/BulkActionModal';
import { useConfigMaps } from '~/hooks/resources';
import { useK8s } from '~/context';
import { useBulkActions } from '~/hooks/useBulkActions';
import { useSelection } from '~/hooks/useSelection';
import { DeleteConfigMap, GetConfigMapYaml } from 'wailsjs/go/app/App';
import { formatAge } from '~/utils/formatting';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import ConfigMapActionsMenu from './ConfigMapActionsMenu';
import { useConfigMapActions } from './useConfigMapActions';
import { configMapSemantics } from './semantics';
import { defaultViewColumns } from '~/lib/views/viewColumns';
import { buildConfigMapViewColumns } from './viewColumns';

// System ConfigMaps auto-created by Kubernetes in every namespace
const SYSTEM_CONFIGMAP_NAMES = ['kube-root-ca.crt'];

const CONFIGMAP_INITIAL_SORT = { key: 'age', direction: 'desc' };
const CONFIGMAP_HIDDEN_BY_DEFAULT = ['keyCount', 'binaryKeys', 'size'];
const CONFIGMAP_VIEW_COLUMNS = defaultViewColumns('configmaps', CONFIGMAP_HIDDEN_BY_DEFAULT);
const NO_DATA: any[] = [];

export default function ConfigMapList({ isVisible }: { isVisible: boolean }) {
    const { currentContext, selectedNamespaces, setSelectedNamespaces, namespaces } = useK8s();
    const selection = useSelection();
    const [hideSystemConfigMaps, setHideSystemConfigMaps] = useState(true);

    const { bulkModalProps, openBulkDelete, exportYaml } = useBulkActions({
        resourceType: 'configmaps', resourceLabel: 'ConfigMap', deleteApi: DeleteConfigMap, getYamlApi: GetConfigMapYaml,
    });

    // The backend view hides system ConfigMaps itself (preset), so the toggle is a view option.
    const viewOptions = useMemo(() => ({
        sort: CONFIGMAP_INITIAL_SORT,
        hide: hideSystemConfigMaps ? ['system'] : [],
        columns: CONFIGMAP_VIEW_COLUMNS,
    }), [hideSystemConfigMaps]);
    const { configMaps, loading, loadState, view } = useConfigMaps(currentContext, selectedNamespaces, isVisible, viewOptions) as any;
    const { handleEditYaml, handleEditKeyValue, handleShowDependencies, handleDelete } = useStableCallbacks(useConfigMapActions());

    // Filter out system ConfigMaps if toggle is enabled
    const filteredConfigMaps = useMemo(() => {
        if (!hideSystemConfigMaps) return configMaps;
        return configMaps.filter((cm: any) => !SYSTEM_CONFIGMAP_NAMES.includes(cm.metadata?.name));
    }, [configMaps, hideSystemConfigMaps]);

    const columns = useMemo(() => [
        { key: 'name', label: 'Name', render: (item: any) => item.metadata?.name, getValue: configMapSemantics.name.getValue },
        { key: 'namespace', label: 'Namespace', render: (item: any) => item.metadata?.namespace, getValue: configMapSemantics.namespace.getValue },
        { key: 'keys', label: 'Keys', render: (item: any) => Object.keys(item.data || {}).join(', '), getValue: configMapSemantics.keys.getValue },
        { key: 'age', label: 'Age', render: (item: any) => formatAge(item.metadata?.creationTimestamp), getValue: configMapSemantics.age.getValue },
        // Hidden by default columns
        {
            key: 'keyCount',
            label: 'Key Count',
            defaultHidden: true,
            render: (item: any) => Object.keys(item.data || {}).length,
            getValue: configMapSemantics.keyCount.getValue,
        },
        {
            key: 'binaryKeys',
            label: 'Binary Keys',
            defaultHidden: true,
            render: (item: any) => {
                const count = Object.keys(item.binaryData || {}).length;
                return count > 0 ? count : <span className="text-gray-500">-</span>;
            },
            getValue: configMapSemantics.binaryKeys.getValue,
        },
        {
            key: 'size',
            label: 'Size',
            defaultHidden: true,
            render: (item: any) => {
                const dataSize = JSON.stringify(item.data || {}).length;
                const binarySize = JSON.stringify(item.binaryData || {}).length;
                const total = dataSize + binarySize;
                if (total < 1024) return `${total} B`;
                return `${(total / 1024).toFixed(1)} KB`;
            },
            getValue: configMapSemantics.size.getValue,
        },
        {
            key: 'actions',
            label: <EllipsisVerticalIcon className="h-5 w-5" />,
            align: 'center',
            render: (item: any) => (
                <MenuBound
                    as={ConfigMapActionsMenu}
                    menuId={`configmap-${item.metadata.uid}`}
                    configMap={item}
                    onEditYaml={handleEditYaml}
                    onShowDependencies={handleShowDependencies}
                    onDelete={handleDelete}
                />
            ),
            getValue: () => '',
            isColumnSelector: true,
            disableSort: true
        }
    ], [handleEditYaml, handleShowDependencies, handleDelete]);

    const viewColumns = useMemo(
        () => buildConfigMapViewColumns({ onEditYaml: handleEditYaml, onShowDependencies: handleShowDependencies, onDelete: handleDelete }),
        [handleEditYaml, handleShowDependencies, handleDelete]);

    const systemToggle = (
        <label
            className="flex items-center gap-2 text-sm text-gray-400 hover:text-gray-300 cursor-pointer select-none no-drag"
            title="Hide kube-root-ca.crt and other system-managed ConfigMaps"
        >
            <input
                type="checkbox"
                checked={hideSystemConfigMaps}
                onChange={(e: any) => setHideSystemConfigMaps(e.target.checked)}
            />
            <span className="whitespace-nowrap">Hide system</span>
        </label>
    );

    return (
        <>
            <ResourceList loadState={loadState}
                title="ConfigMaps"
                columns={view ? viewColumns : columns}
                source={view ?? null}
                data={view ? NO_DATA : filteredConfigMaps}
                isLoading={loading}
                namespaces={namespaces}
                currentNamespace={selectedNamespaces}
                onNamespaceChange={setSelectedNamespaces}
                showNamespaceSelector={true}
                multiSelectNamespaces={true}
                initialSort={CONFIGMAP_INITIAL_SORT}
                resourceType="configmaps"
                onRowClick={handleEditKeyValue}
                selectable={true}
                selection={selection}
                onBulkDelete={openBulkDelete}
                customHeaderActions={systemToggle}
            />
            <BulkActionModal {...bulkModalProps} action="delete" actionLabel="Delete" onExportYaml={exportYaml} />
        </>
    );
}
