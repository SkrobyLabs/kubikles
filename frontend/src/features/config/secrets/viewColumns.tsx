import React from 'react';
import { EllipsisVerticalIcon } from '@heroicons/react/24/outline';
import MenuBound from '~/components/shared/MenuBound';
import { formatAge } from '~/utils/formatting';
import { defineViewColumns, type ViewColumn } from '~/lib/views/viewColumns';
import SecretActionsMenu from './SecretActionsMenu';
import { formatSecretSize } from './semantics';

export interface SecretViewColumnDeps {
    onEditYaml: (item: any) => void;
    onShowDependencies: (item: any) => void;
    onDelete: (item: any) => void;
}

/**
 * Presentation of the windowed Secret list. Keys shows the number of data keys (the key names need
 * the object). Size is computed in Go from the data, which never leaves the backend; it is empty until
 * the backend holds the data, which it does only while the Size column is shown.
 */
export function buildSecretViewColumns(deps: SecretViewColumnDeps): ViewColumn[] {
    return defineViewColumns('secrets', [
        { key: 'name', label: 'Name', render: item => item.metadata.name },
        { key: 'namespace', label: 'Namespace', render: item => item.metadata.namespace },
        { key: 'type', label: 'Type', render: item => item.cells.type },
        { key: 'age', label: 'Age', render: item => formatAge(item.cells.age ?? undefined) },
        {
            key: 'keys',
            label: 'Keys',
            defaultHidden: true,
            render: item => {
                const n = item.cells.keys;
                if (!n) return <span className="text-gray-500">-</span>;
                return <span>{n} key{n > 1 ? 's' : ''}</span>;
            },
        },
        // No value (a dash) until the backend holds the data to sum.
        { key: 'size', label: 'Size', defaultHidden: true, render: item => (item.cells.size == null ? <span className="text-gray-500">-</span> : formatSecretSize(item.cells.size)) },
    ], [{
        key: 'actions',
        label: <EllipsisVerticalIcon className="h-5 w-5" />,
        align: 'center',
        render: (item: any) => (
            <MenuBound
                as={SecretActionsMenu}
                menuId={`secret-${item.metadata.uid}`}
                secret={item}
                onEditYaml={deps.onEditYaml}
                onShowDependencies={deps.onShowDependencies}
                onDelete={deps.onDelete}
            />
        ),
        isColumnSelector: true,
        disableSort: true,
    }]);
}
