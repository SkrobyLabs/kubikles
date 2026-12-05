import { isReplacedError, selectedUid } from '~/utils/checkedDelete';
import React from 'react';
import { useUI } from '~/context';
import { useK8s } from '~/context';
import { useNotification } from '~/context';
import { DeleteCRD, DeleteCRDWithUID } from 'wailsjs/go/main/App';
import { LazyYamlEditor as YamlEditor } from '~/components/lazy';
import Logger from '~/utils/Logger';
import { K8sCustomResourceDefinition } from '~/types/k8s';
import { BaseResourceActionsReturn } from '~/hooks/useBaseResourceActions';
import { useLinkOpener } from '~/lib/links/openers';
import { viewForKind } from '~/lib/links/kinds';

/**
 * Return type for useCRDActions
 */
export interface CRDActionsReturn extends Pick<BaseResourceActionsReturn<K8sCustomResourceDefinition>, 'handleEditYaml'> {
    handleDelete: (crd: K8sCustomResourceDefinition) => void;
}

export const useCRDActions = (): any => {
    const { openTab, closeTab, openModal, closeModal } = useUI();
    const { currentContext } = useK8s();
    const { addNotification } = useNotification();

    const handleEditYaml = (crd: K8sCustomResourceDefinition): void => {
        Logger.info("Opening CRD YAML editor", { name: crd.metadata.name }, 'k8s');
        const tabId = `crd-${currentContext}-${crd.metadata.name}`;
        openTab({
            id: tabId,
            title: `${crd.metadata.name}`,
            content: (
                <YamlEditor
                    resourceType="crd"
                    resourceName={crd.metadata.name}
                    onClose={() => closeTab(tabId)}
                    tabContext={currentContext}
                />
            ),
            resourceMeta: { kind: 'CustomResourceDefinition', name: crd.metadata.name },
        });
    };

    const handleDelete = (crd: K8sCustomResourceDefinition): void => {
        const name = crd.metadata.name;
        Logger.info("Delete CRD requested", { name }, 'k8s');

        openModal({
            title: `Delete CRD ${name}?`,
            content: `Are you sure you want to delete CustomResourceDefinition "${name}"? This will remove the CRD and all custom resources of this type from the cluster. This action cannot be undone.`,
            confirmText: 'Delete',
            confirmStyle: 'danger',
            onConfirm: async (): Promise<void> => {
                try {
                    const uid = selectedUid(crd);
                    if (uid) {
                        await DeleteCRDWithUID(name, uid);
                    } else {
                        await DeleteCRD(name);
                    }
                    Logger.info("CRD deleted successfully", { name }, 'k8s');
                    closeModal();
                } catch (err: any) {
                    if (isReplacedError(err)) {
                        closeModal();
                        addNotification({ type: 'warning', title: 'CustomResourceDefinition not deleted', message: String(err.message || err) });
                        return;
                    }
                    Logger.error("Failed to delete CRD", err, 'k8s');
                    addNotification({ type: 'error', title: 'Failed to delete CRD', message: String(err) });
                }
            }
        });
    };

    useLinkOpener(viewForKind('CustomResourceDefinition'), 'edit', handleEditYaml);

    return {
        handleEditYaml,
        handleDelete
    };
};
