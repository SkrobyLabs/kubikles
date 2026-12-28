import React from 'react';
import { useUI } from '../context';
import { useK8s } from '../context';
import { useNotification } from '../context';
import { LazyYamlEditor, LazyDependencyGraph } from '../components/lazy';
import Logger from '../utils/Logger';
import { getResourceIcon } from '../utils/resourceIcons';
import { K8sResource } from '../types/k8s';
import { KIND_BY_RESOURCE_TYPE, isReplacedError, selectedUid, deleteChecked } from '../utils/checkedDelete';
import { useLinkOpener } from '../lib/links/openers';
import { normalizeKind, viewForKind } from '../lib/links/kinds';

/**
 * Configuration for useBaseResourceActions hook
 */
export interface BaseResourceActionsConfig<T extends K8sResource = K8sResource> {
  /** Resource type identifier (e.g., 'deployment', 'configmap') */
  resourceType: string;
  /** Human-readable label (e.g., 'Deployment', 'ConfigMap') */
  resourceLabel: string;
  /** Component to render for details view */
  DetailsComponent: React.ComponentType<any>;
  /** Prop name for passing resource to DetailsComponent (e.g., 'deployment') */
  detailsPropName: string;
  /** Whether the resource is namespaced (default: true) */
  isNamespaced?: boolean;
  /** Whether to include dependency graph action (default: true) */
  hasDependencies?: boolean;
  /** Custom function to get tab title from resource (defaults to metadata.name) */
  getTabTitle?: (resource: T) => string | undefined;
}

/**
 * Options for delete handler
 */
export interface DeleteHandlerOptions {
  /** Custom confirmation message */
  confirmMessage?: string;
}

/**
 * Return type for useBaseResourceActions
 */
export interface BaseResourceActionsReturn<T extends K8sResource = K8sResource> {
  handleShowDetails: (resource: T) => void;
  handleEditYaml: (resource: T) => void;
  handleShowDependencies: ((resource: T) => void) | undefined;
  createDeleteHandler: (
    deleteFn: (resource: T) => Promise<void>,
    options?: DeleteHandlerOptions
  ) => (resource: T) => void;
  // Exposed context for custom handlers
  openTab: ReturnType<typeof useUI>['openTab'];
  closeTab: ReturnType<typeof useUI>['closeTab'];
  openModal: ReturnType<typeof useUI>['openModal'];
  closeModal: ReturnType<typeof useUI>['closeModal'];
  currentContext: string;
  addNotification: ReturnType<typeof useNotification>['addNotification'];
}

/**
 * Creates standard resource action handlers for showing details, editing YAML,
 * showing dependencies, and deleting resources.
 *
 * @param config - Configuration object
 * @returns Object containing action handlers
 */
export function useBaseResourceActions<T extends K8sResource = K8sResource>(
  config: BaseResourceActionsConfig<T>
): BaseResourceActionsReturn<T> {
  const { openTab, closeTab, openModal, closeModal } = useUI();
  const { currentContext } = useK8s();
  const { addNotification } = useNotification();

  const {
    resourceType,
    resourceLabel,
    DetailsComponent,
    detailsPropName,
    isNamespaced = true,
    hasDependencies = true,
    getTabTitle = (resource: T) => resource.metadata?.name,
  } = config;

  /**
   * Opens a details tab for the resource
   */
  const handleShowDetails = (resource: T): void => {
    const name = resource.metadata?.name;
    const namespace = resource.metadata?.namespace;
    Logger.info(`Opening ${resourceLabel} details`, { namespace, name }, 'k8s');

    const tabId = `details-${resourceType}-${currentContext}-${isNamespaced && namespace ? `${namespace}/${name}` : name}`;
    const props = {
      [detailsPropName]: resource,
      tabContext: currentContext,
    };

    openTab({
      id: tabId,
      title: getTabTitle(resource) || name || 'Unknown',
      icon: getResourceIcon(resourceType),
      content: <DetailsComponent {...props} />,
      resourceMeta: { kind: resourceLabel, name, namespace, uid: resource.metadata?.uid },
    });
  };

  /**
   * Opens a YAML editor tab for the resource
   */
  const handleEditYaml = (resource: T): void => {
    const name = resource.metadata?.name;
    const namespace = resource.metadata?.namespace;
    Logger.info(`Opening ${resourceLabel} YAML editor`, { namespace, name }, 'k8s');

    const tabId = `yaml-${resourceType}-${currentContext}-${isNamespaced && namespace ? `${namespace}/${name}` : name}`;
    openTab({
      id: tabId,
      title: name || 'Unknown',
      icon: getResourceIcon(resourceType),
      actionLabel: 'Edit',
      content: (
        <LazyYamlEditor
          resourceType={resourceType}
          namespace={isNamespaced ? namespace : undefined}
          resourceName={name}
          onClose={() => closeTab(tabId)}
          tabContext={currentContext}
        />
      ),
      resourceMeta: { kind: resourceLabel, name, namespace, uid: resource.metadata?.uid },
    });
  };

  /**
   * Opens a dependency graph tab for the resource
   */
  const handleShowDependencies = hasDependencies
    ? (resource: T): void => {
        const name = resource.metadata?.name;
        const namespace = resource.metadata?.namespace;
        Logger.info(`Opening ${resourceLabel} dependency graph`, {
          namespace,
          name,
        }, 'k8s');

        const tabId = `deps-${resourceType}-${currentContext}-${isNamespaced && namespace ? `${namespace}/${name}` : name}`;
        openTab({
          id: tabId,
          title: name || 'Unknown',
          icon: getResourceIcon(resourceType),
          actionLabel: 'Deps',
          content: (
            <LazyDependencyGraph
              tabContext={currentContext}
              resourceType={resourceType}
              namespace={isNamespaced ? namespace : undefined}
              resourceName={name}
              onClose={() => closeTab(tabId)}
            />
          ),
          resourceMeta: { kind: resourceLabel, name, namespace, uid: resource.metadata?.uid },
        });
      }
    : undefined;

  /**
   * Creates a delete handler with confirmation modal
   * @param deleteFn - The delete function to call
   * @param options - Additional options
   * @returns Delete handler
   */
  const createDeleteHandler = (
    deleteFn: (resource: T) => Promise<void>,
    options: DeleteHandlerOptions = {}
  ): ((resource: T) => void) => {
    return (resource: T): void => {
      const name = resource.metadata?.name;
      const namespace = resource.metadata?.namespace;
      Logger.info(`Delete ${resourceLabel} requested`, { namespace, name }, 'k8s');

      const confirmMessage =
        options.confirmMessage ||
        `Are you sure you want to delete ${resourceLabel.toLowerCase()} "${name}"? This action cannot be undone.`;

      openModal({
        title: `Delete ${resourceLabel} ${name}?`,
        content: confirmMessage,
        confirmText: 'Delete',
        confirmStyle: 'danger',
        onConfirm: async () => {
          try {
            const uid = selectedUid(resource);
            if (uid && KIND_BY_RESOURCE_TYPE[resourceType.toLowerCase()]) {
              // The object was selected by uid: the backend refuses to touch a
              // different object that now has the same name.
              await deleteChecked(resourceType, isNamespaced ? (namespace || '') : '', name || '', uid, () => deleteFn(resource));
            } else {
              await deleteFn(resource);
            }
            Logger.info(`${resourceLabel} deleted successfully`, {
              namespace,
              name,
            }, 'k8s');
            closeModal();
          } catch (err: any) {
            if (isReplacedError(err)) {
              // Nothing was deleted: the object under this name is a newer one.
              Logger.warn(`${resourceLabel} replaced since selected`, { namespace, name }, 'k8s');
              closeModal();
              addNotification({
                type: 'warning',
                title: `${resourceLabel} not deleted`,
                message: String(err.message || err),
              });
              return;
            }
            Logger.error(`Failed to delete ${resourceLabel}`, err, 'k8s');
            addNotification({
              type: 'error',
              title: `Failed to delete ${resourceLabel.toLowerCase()}`,
              message: String(err.message || err),
            });
          }
        },
      });
    };
  };

  // Kubikles links open these tabs through the same handlers.
  const linkView = viewForKind(normalizeKind(resourceLabel));
  useLinkOpener(linkView, 'details', handleShowDetails);
  useLinkOpener(linkView, 'edit', handleEditYaml);
  useLinkOpener(linkView, 'deps', handleShowDependencies);

  return {
    handleShowDetails,
    handleEditYaml,
    handleShowDependencies,
    createDeleteHandler,
    // Expose context for custom handlers
    openTab,
    closeTab,
    openModal,
    closeModal,
    currentContext,
    addNotification,
  };
}
