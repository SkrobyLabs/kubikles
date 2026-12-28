import React, { useMemo, useState, useCallback } from 'react';
import ResourceList from '~/components/shared/ResourceList';
import { useStableCallbacks } from '~/hooks/useStableCallbacks';
import MenuBound from '~/components/shared/MenuBound';
import BulkActionModal from '~/components/shared/BulkActionModal';
import { useCRDs } from '~/hooks/useCRDs';
import { defaultViewColumns } from '~/lib/views/viewColumns';
import { crdSemantics, crdVersionBadges } from './semantics';
import { buildCRDViewColumns, renderVersionBadges, CRD_HIDDEN_BY_DEFAULT, CRD_PINNED_COLUMNS } from './viewColumns';
import { DefinitionBrowser } from '~/components/shared/inspection/DefinitionBrowser';
import { InspectionAction, InspectionPanel } from '~/components/shared/inspection/ObjectLink';
import { useListed } from '~/components/shared/inspection/related';
import { useWithFullObject } from '~/hooks/useViewObject';
import { ListCRDs } from 'wailsjs/go/app/App';
import { useUI, useK8s } from '~/context';
import { useSelection } from '~/hooks/useSelection';
import { useBulkActions } from '~/hooks/useBulkActions';
import { DeleteCRD, DeleteCRDWithUID, GetCRDYaml } from 'wailsjs/go/app/App';
import { formatAge } from '~/utils/formatting';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import CRDActionsMenu from './CRDActionsMenu';
import { useCRDActions } from './useCRDActions';

const CRD_INITIAL_SORT = { key: 'age', direction: 'desc' };
const CRD_VIEW_OPTIONS = { sort: CRD_INITIAL_SORT, columns: defaultViewColumns('crds', CRD_HIDDEN_BY_DEFAULT) };
const NO_DATA: any[] = [];

export default function CRDList({ isVisible }: { isVisible: boolean }) {
    const { currentContext } = useK8s();
    const { openTab } = useUI();
    const { crds, loading, loadState, view } = useCRDs(currentContext, isVisible, CRD_VIEW_OPTIONS) as any;
    const { handleEditYaml } = useStableCallbacks(useCRDActions());
    const selection = useSelection();

    // Wrap APIs to match useBulkActions signature (context, name) for cluster-scoped
    const deleteApi = useCallback((_context: any, name: any) => DeleteCRD(name), []);
    const deleteApiWithUid = useCallback((_namespace: string, name: string, uid: string) => DeleteCRDWithUID(name, uid), []);
    const getYamlApi = useCallback((name: any) => GetCRDYaml(name), []);

    const {
        bulkModalProps,
        openBulkDelete,
        exportYaml,
    } = useBulkActions({
        resourceLabel: 'CustomResourceDefinition',
        resourceType: 'crds',
        isNamespaced: false,
        deleteApi,
        deleteApiWithUid,
        getYamlApi,

    });

    const columns = useMemo(() => [
        {
            key: 'resource',
            label: 'Resource',
            render: (item: any) => item.spec?.names?.kind || '-',
            getValue: crdSemantics.resource.getValue
        },
        {
            key: 'group',
            label: 'Group',
            render: (item: any) => item.spec?.group || '-',
            getValue: crdSemantics.group.getValue
        },
        {
            key: 'version',
            label: 'Version',
            render: (item: any) => renderVersionBadges(crdVersionBadges(item)),
            getValue: crdSemantics.version.getValue
        },
        {
            key: 'scope',
            label: 'Scope',
            render: (item: any) => item.spec?.scope || '-',
            getValue: crdSemantics.scope.getValue
        },
        {
            key: 'age',
            label: 'Age',
            render: (item: any) => formatAge(item.metadata?.creationTimestamp),
            getValue: crdSemantics.age.getValue
        },
        {
            key: 'actions',
            label: <EllipsisVerticalIcon className="h-5 w-5" />,
            align: 'center',
            render: (item: any) => (
                <MenuBound
                    as={CRDActionsMenu}
                    menuId={`crd-${item.metadata.uid}`}
                    crd={item}
                    onEditYaml={handleEditYaml}
                    onDelete={(crd: any) => openBulkDelete([crd])}
                />
            ),
            getValue: () => '',
            isColumnSelector: true,
            disableSort: true
        }
    ], [handleEditYaml, openBulkDelete]);

    const viewColumns = useMemo(
        () => buildCRDViewColumns({ onEditYaml: handleEditYaml, onDelete: (crd: any) => openBulkDelete([crd]) }),
        [handleEditYaml, openBulkDelete]);

    const group = useListed(view, crds, ['*'], () => ListCRDs());
    const withObject = useWithFullObject(view ?? null);
    const inspect = useMemo(() => withObject((item: any) => openTab({
        id: ['definition', currentContext, item.metadata.uid].join('/'), title: item.metadata.name, context: currentContext,
        content: <InspectionPanel title={item.spec.names.kind} scope={item.spec.group} context={currentContext}>
            <DefinitionBrowser read={async () => [item]} single onEdit={handleEditYaml} />
        </InspectionPanel>,
    })), [withObject, currentContext, openTab, handleEditYaml]);

    return (
        <>
            <ResourceList
                onFilteredUidsChange={group.track}
                customHeaderActions={<InspectionAction title="API groups" scope="Cluster">
                    <DefinitionBrowser read={group.read} onEdit={handleEditYaml} />
                </InspectionAction>}
                title="Custom Resource Definitions"
                loadState={loadState}
                columns={view ? viewColumns : columns}
                source={view ?? null}
                viewPinnedColumns={CRD_PINNED_COLUMNS}
                data={view ? NO_DATA : crds}
                isLoading={loading}
                showNamespaceSelector={false}
                initialSort={CRD_INITIAL_SORT}
                resourceType="crds"
                onRowClick={inspect}
                selectable={true}
                selection={selection}
                onBulkDelete={openBulkDelete}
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
