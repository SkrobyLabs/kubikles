import React, { useMemo, useState } from 'react';
import ResourceList from '~/components/shared/ResourceList';
import { useStableCallbacks } from '~/hooks/useStableCallbacks';
import MenuBound from '~/components/shared/MenuBound';
import BulkActionModal from '~/components/shared/BulkActionModal';
import { useSecrets } from '~/hooks/resources';
import { useK8s } from '~/context';
import { useSelection } from '~/hooks/useSelection';
import { useBulkActions } from '~/hooks/useBulkActions';
import { DeleteSecret, GetSecretYaml } from 'wailsjs/go/app/App';
import { formatAge } from '~/utils/formatting';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import SecretActionsMenu from './SecretActionsMenu';
import { useSecretActions } from './useSecretActions';
import { HELM_RELEASE_SECRET_TYPE, formatSecretSize, secretSemantics } from './semantics';
import { defaultViewColumns } from '~/lib/views/viewColumns';
import { buildSecretViewColumns } from './viewColumns';

const SECRET_INITIAL_SORT = { key: 'age', direction: 'desc' };
// Key count is available without enabling the more expensive Size column.
const SECRET_VIEW_COLUMNS = defaultViewColumns('secrets', ['size']);
const NO_DATA: any[] = [];

export default function SecretList({ isVisible }: { isVisible: boolean }) {
    const { currentContext, selectedNamespaces, setSelectedNamespaces, namespaces } = useK8s();
    const [hideHelmSecrets, setHideHelmSecrets] = useState(true);
    const viewOptions = useMemo(() => ({
        sort: SECRET_INITIAL_SORT,
        hide: hideHelmSecrets ? ['helm'] : [],
        columns: SECRET_VIEW_COLUMNS,
    }), [hideHelmSecrets]);
    const { secrets, loading, loadState, view } = useSecrets(currentContext, selectedNamespaces, isVisible, viewOptions) as any;

    // Filter out Helm release secrets if toggle is enabled
    const filteredSecrets = useMemo(() => {
        if (!hideHelmSecrets) return secrets;
        return secrets.filter((secret: any) => secret.type !== HELM_RELEASE_SECRET_TYPE);
    }, [secrets, hideHelmSecrets]);
    const { handleEditYaml, handleEditKeyValue, handleShowDependencies } = useStableCallbacks(useSecretActions());
    const selection = useSelection();

    const {
        bulkModalProps,
        openBulkDelete,
        exportYaml,
    } = useBulkActions({
        resourceLabel: 'Secret',
        resourceType: 'secrets',
        isNamespaced: true,
        deleteApi: DeleteSecret,
        getYamlApi: GetSecretYaml,

    });

    const columns = useMemo(() => [
        { key: 'name', label: 'Name', render: (item: any) => item.metadata?.name, getValue: secretSemantics.name.getValue },
        { key: 'namespace', label: 'Namespace', render: (item: any) => item.metadata?.namespace, getValue: secretSemantics.namespace.getValue },
        { key: 'type', label: 'Type', render: (item: any) => item.type, getValue: secretSemantics.type.getValue },
        { key: 'age', label: 'Age', render: (item: any) => formatAge(item.metadata?.creationTimestamp), getValue: secretSemantics.age.getValue },
        {
            key: 'keys',
            label: 'Keys',
            filterType: 'numeric',
            render: (item: any) => {
                const keys = Object.keys(item.data || {});
                const count = item.dataKeys ?? (item.data ? keys.length : null);
                if (count == null) return <span className="text-gray-500">-</span>;
                return <span title={keys.join('\n')}>{count} key{count !== 1 ? 's' : ''}</span>;
            },
            getValue: secretSemantics.keys.getValue,
        },
        {
            key: 'size',
            label: 'Size',
            defaultHidden: true,
            render: (item: any) => {
                if (!item.data) return <span title="Value sizes unavailable in metadata">—</span>;
                // Secrets data is base64 encoded, so actual size is ~75% of stored size
                return formatSecretSize(Object.values(item.data || {}).reduce((sum: any, v: any) => sum + (v?.length || 0), 0) as number);
            },
            getValue: secretSemantics.size.getValue,
        },
        {
            key: 'actions',
            label: <EllipsisVerticalIcon className="h-5 w-5" />,
            align: 'center',
            render: (item: any) => (
                <MenuBound
                    as={SecretActionsMenu}
                    menuId={`secret-${item.metadata.uid}`}
                    secret={item}
                    onEditYaml={handleEditYaml}
                    onShowDependencies={handleShowDependencies}
                    onDelete={(item: any) => openBulkDelete([item])}
                />
            ),
            getValue: () => '',
            isColumnSelector: true,
            disableSort: true
        }
    ], [handleEditYaml, handleShowDependencies, openBulkDelete]);

    const viewColumns = useMemo(
        () => buildSecretViewColumns({ onEditYaml: handleEditYaml, onShowDependencies: handleShowDependencies, onDelete: (item: any) => openBulkDelete([item]) }),
        [handleEditYaml, handleShowDependencies, openBulkDelete]);

    const helmToggle = (
        <label
            className="flex items-center gap-2 text-sm text-gray-400 hover:text-gray-300 cursor-pointer select-none no-drag"
            title="Hide Secrets that store Helm release history"
        >
            <input
                type="checkbox"
                checked={hideHelmSecrets}
                onChange={(e: any) => setHideHelmSecrets(e.target.checked)}
            />
            <span className="whitespace-nowrap">Hide Helm</span>
        </label>
    );

    return (
        <>
            <ResourceList loadState={loadState}
                title="Secrets"
                columns={view ? viewColumns : columns}
                source={view ?? null}
                data={view ? NO_DATA : filteredSecrets}
                isLoading={loading}
                namespaces={namespaces}
                currentNamespace={selectedNamespaces}
                onNamespaceChange={setSelectedNamespaces}
                showNamespaceSelector={true}
                multiSelectNamespaces={true}
                initialSort={SECRET_INITIAL_SORT}
                resourceType="secrets"
                onRowClick={handleEditKeyValue}
                selectable={true}
                selection={selection}
                onBulkDelete={openBulkDelete}
                customHeaderActions={helmToggle}
            />
            <BulkActionModal
                {...bulkModalProps}
                action="delete"
                actionLabel="Delete"
                onExportYaml={exportYaml}
            />
        </>
    );
}
