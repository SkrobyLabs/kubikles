import { deleteChecked, isReplacedError, selectedUid } from '~/utils/checkedDelete';
import { useBaseResourceActions, BaseResourceActionsReturn } from '~/hooks/useBaseResourceActions';
import { DeleteNamespace } from 'wailsjs/go/main/App';
import NamespaceDetails from '~/components/shared/NamespaceDetails';
import Logger from '~/utils/Logger';
import { K8sNamespace } from '~/types/k8s';

/**
 * Return type for useNamespaceActions
 */
export interface NamespaceActionsReturn extends Pick<BaseResourceActionsReturn<K8sNamespace>, 'handleShowDetails' | 'handleEditYaml'> {
    handleDelete: (namespace: K8sNamespace) => void;
}

export const useNamespaceActions = (): any => {
    const {
        handleShowDetails,
        handleEditYaml,
        openModal,
        closeModal,
        addNotification,
    } = useBaseResourceActions<K8sNamespace>({
        resourceType: 'namespace',
        resourceLabel: 'Namespace',
        DetailsComponent: NamespaceDetails,
        detailsPropName: 'namespace',
        isNamespaced: false,
        hasDependencies: false,
    });

    // Custom delete handler for namespace-specific warning
    const handleDelete = (namespace: K8sNamespace): void => {
        const name = namespace.metadata.name;
        Logger.info("Delete Namespace requested", { name }, 'k8s');

        const systemNamespaces = ['default', 'kube-system', 'kube-public', 'kube-node-lease'];
        const isSystemNamespace = systemNamespaces.includes(name);

        openModal({
            title: `Delete Namespace ${name}?`,
            content: isSystemNamespace
                ? `WARNING: "${name}" is a system namespace. Deleting it may cause cluster issues!\n\nThis will delete ALL resources within this namespace!`
                : `Are you sure you want to delete namespace "${name}"?\n\nThis will delete ALL resources within this namespace!`,
            confirmText: 'Delete',
            confirmStyle: 'danger',
            onConfirm: async (): Promise<void> => {
                try {
                    await deleteChecked('namespace', '', name, selectedUid(namespace), () => DeleteNamespace(name));
                    Logger.info("Namespace deleted successfully", { name }, 'k8s');
                    closeModal();
                } catch (err: any) {
                    if (isReplacedError(err)) {
                        closeModal();
                        addNotification({ type: 'warning', title: 'Namespace not deleted', message: String(err.message || err) });
                        return;
                    }
                    Logger.error("Failed to delete namespace", err, 'k8s');
                    addNotification({ type: 'error', title: 'Failed to delete namespace', message: String(err) });
                }
            }
        });
    };

    return {
        handleShowDetails,
        handleEditYaml,
        handleDelete
    };
};
