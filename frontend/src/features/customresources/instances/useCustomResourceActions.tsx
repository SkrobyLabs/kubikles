import { isReplacedError, selectedUid } from '~/utils/checkedDelete';
import React from 'react';
import { useUI } from '~/context';
import { useK8s } from '~/context';
import { useNotification } from '~/context';
import {
    GetCustomResourceYaml,
    UpdateCustomResourceYaml,
    DeleteCustomResource,
    DeleteCustomResourceWithUID
} from 'wailsjs/go/app/App';
import { LazyYamlEditor as YamlEditor } from '~/components/lazy';
import CustomResourceDetails from '~/components/shared/CustomResourceDetails';
import { K8sResource } from '~/types/k8s';
import { getResourceIcon } from '~/utils/resourceIcons';
import { useLinkOpener } from '~/lib/links/openers';
import { crViewId } from '~/lib/links/kinds';

/**
 * CRD Information for custom resource operations
 */
export interface CRDInfo {
    group: string;
    version: string;
    resource: string;
    kind: string;
    namespaced: boolean;
}

/**
 * Return type for useCustomResourceActions
 */
export interface CustomResourceActionsReturn {
    handleShowDetails: (resource: K8sResource) => void;
    handleEditYaml: (resource: K8sResource) => void;
    handleDelete: (resource: K8sResource) => void;
}

/**
 * Hook for custom resource instance actions (edit, delete, show details)
 */
export const useCustomResourceActions = (crdInfo: CRDInfo): any => {
    const { openTab, closeTab, openModal, closeModal } = useUI();
    const { currentContext } = useK8s();
    const { addNotification } = useNotification();
    // The list view of this custom resource: links name it, because a Kind alone is ambiguous.
    const linkView = crViewId({ group: crdInfo.group, version: crdInfo.version, plural: crdInfo.resource, kind: crdInfo.kind, namespaced: crdInfo.namespaced });

    const handleShowDetails = (resource: K8sResource): void => {
        const name = resource.metadata?.name;
        const namespace = resource.metadata?.namespace || '';
        const tabId = `details-cr-${currentContext}-${crdInfo.group}-${crdInfo.version}-${crdInfo.resource}-${namespace ? `${namespace}/${name}` : name}`;

        openTab({
            id: tabId,
            title: name || 'Unknown',
            icon: getResourceIcon('customresource'),
            content: (
                <CustomResourceDetails
                    resource={resource}
                    crdInfo={crdInfo}
                    tabContext={currentContext}
                />
            ),
            resourceMeta: { kind: crdInfo.kind, name, namespace: namespace || undefined },
            linkTarget: name ? { kind: crdInfo.kind, view: linkView, action: 'details', namespace: namespace || undefined, name } : undefined,
        });
    };

    const handleEditYaml = (resource: K8sResource): void => {
        const name = resource.metadata?.name;
        const namespace = resource.metadata?.namespace || '';
        const tabId = `${currentContext}-cr-yaml-${crdInfo.group}-${crdInfo.version}-${crdInfo.resource}-${namespace}-${name}`;

        openTab({
            id: tabId,
            context: currentContext,
            title: `${name} (${crdInfo.kind})`,
            content: (
                <YamlEditor
                    resourceType="customresource"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    getYamlFn={() => GetCustomResourceYaml(crdInfo.group, crdInfo.version, crdInfo.resource, namespace, name)}
                    updateYamlFn={(content: string) => UpdateCustomResourceYaml(crdInfo.group, crdInfo.version, crdInfo.resource, namespace, name, content)}
                    tabContext={currentContext}
                />
            ),
            resourceMeta: { kind: crdInfo.kind, name, namespace: namespace || undefined },
            linkTarget: name ? { kind: crdInfo.kind, view: linkView, action: 'edit', namespace: namespace || undefined, name } : undefined,
        });
    };

    useLinkOpener(linkView, 'details', handleShowDetails);
    useLinkOpener(linkView, 'edit', handleEditYaml);

    const handleDelete = (resource: K8sResource): void => {
        const name = resource.metadata?.name;
        const namespace = resource.metadata?.namespace || '';
        const displayName = namespace ? `${namespace}/${name}` : name;

        openModal({
            title: `Delete ${crdInfo.kind}`,
            content: `Are you sure you want to delete ${crdInfo.kind} "${displayName}"? This action cannot be undone.`,
            confirmText: 'Delete',
            confirmStyle: 'danger',
            onConfirm: async (): Promise<void> => {
                try {
                    const uid = selectedUid(resource);
                    if (uid) {
                        await DeleteCustomResourceWithUID(crdInfo.group, crdInfo.version, crdInfo.resource, namespace, name!, uid);
                    } else {
                        await DeleteCustomResource(crdInfo.group, crdInfo.version, crdInfo.resource, namespace, name);
                    }
                    closeModal();
                } catch (err: any) {
                    if (isReplacedError(err)) {
                        closeModal();
                        addNotification({ type: 'warning', title: `${crdInfo.kind} not deleted`, message: String(err.message || err) });
                        return;
                    }
                    console.error(`Failed to delete ${crdInfo.kind}:`, err);
                    // The modal will stay open so user can see the error or retry
                }
            },
            onClose: (): void => closeModal()
        });
    };

    return { handleShowDetails, handleEditYaml, handleDelete };
};
