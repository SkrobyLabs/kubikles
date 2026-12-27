import { useState, useCallback, useRef } from 'react';
import { SaveYamlBackup, DeleteObjectWithUID, ApplyBulkTarget } from 'wailsjs/go/app/App';
import { app, type k8s } from 'wailsjs/go/models';
import Logger from '../utils/Logger';
import { sleep } from '../utils/bulkExecutor';
import { KIND_BY_RESOURCE_TYPE, isReplacedError, selectedUid } from '../utils/checkedDelete';

// Resource metadata interface matching K8s ObjectMeta
interface ResourceMetadata {
    namespace?: string;
    name: string;
    uid?: string;
}

// Generic resource interface with metadata
interface Resource {
    metadata?: ResourceMetadata;
}

// Bulk action type
type BulkActionType = 'delete' | 'restart' | string;

// Modal state
interface BulkActionModalState {
    isOpen: boolean;
    action: BulkActionType | null;
    items: Resource[];
}

// Result of a single bulk action operation
interface BulkActionResult {
    name: string;
    namespace: string;
    success: boolean;
    message: string;
    attempt?: number;
    /**
     * True when the object was replaced (same name, different uid) after it was
     * selected and the backend refused to touch the newcomer. Not counted as a
     * failure; nothing was changed.
     */
    skipped?: boolean;
}

// Progress tracking state
interface BulkProgressState {
    current: number;
    total: number;
    status: 'idle' | 'inProgress' | 'paused' | 'complete';
    results: BulkActionResult[];
}

// API function signatures
type NamespacedApiFn = (namespace: string, name: string) => Promise<void>;
type ClusterScopedApiFn = (name: string) => Promise<void>;
// Identity-checked variant: namespace is '' for cluster-scoped kinds.
type UidApiFn = (namespace: string, name: string, uid: string) => Promise<void>;
type GetYamlApiFn = ((namespace: string, name: string) => Promise<string>) | ((name: string) => Promise<string>);

// Configuration for the hook
interface UseBulkActionsConfig {
    customResource?: Pick<k8s.BulkTarget, 'group' | 'version' | 'resource'>;
    resourceLabel: string;
    resourceType: string;
    isNamespaced?: boolean;
    deleteApi: NamespacedApiFn | ClusterScopedApiFn;
    restartApi?: NamespacedApiFn | ClusterScopedApiFn;
    customApis?: Record<string, NamespacedApiFn | ClusterScopedApiFn>;
    /**
     * Identity-checked delete used for items that carry a uid. Defaults to the
     * generic DeleteObjectWithUID for the kind of resourceType, when it has one.
     */
    deleteApiWithUid?: UidApiFn;
    /** Identity-checked variants of customApis, by action type. */
    customApisWithUid?: Record<string, UidApiFn>;
    getYamlApi: GetYamlApiFn;
}

// Export options for YAML backup
interface ExportYamlOptions {
    onProgress?: (current: number, total: number) => void;
    signal?: AbortSignal;
}

// Props that can be spread directly onto <BulkActionModal>
interface BulkModalProps {
    kind: string;
    customResource?: UseBulkActionsConfig['customResource'];
    isOpen: boolean;
    onClose: () => void;
    items: Resource[];
    onConfirm: (items: Resource[], delayMs: number, targets: k8s.BulkTarget[], signal: AbortSignal) => Promise<void>;
    onPause: () => void;
    onResume: () => void;
    progress: BulkProgressState;
}

// Return type of the hook
interface UseBulkActionsReturn {
    bulkActionModal: BulkActionModalState;
    bulkProgress: BulkProgressState;
    bulkModalProps: BulkModalProps;
    openBulkDelete: (items: Resource[]) => void;
    openBulkRestart?: (items: Resource[]) => void;
    openBulkCustomAction: (items: Resource[], actionType: string) => void;
    closeBulkAction: () => void;
    confirmBulkAction: (items: Resource[], delayMs?: number) => Promise<void>;
    pauseBulkAction: () => void;
    resumeBulkAction: () => void;
    exportYaml: (items: Resource[], options?: ExportYamlOptions) => Promise<void>;
    supportsRestart: boolean;
}

/**
 * Hook for managing bulk actions (delete, restart) on resources.
 * Provides unified state management and handlers for BulkActionModal.
 *
 * Also supports single-resource deletion by passing a single-item array,
 * providing consistent UX for both single and bulk operations.
 */
export function useBulkActions(config: UseBulkActionsConfig): UseBulkActionsReturn {
    const {
        resourceLabel,
        resourceType,
        isNamespaced = true,
        deleteApi,
        restartApi,
        customApis,
        deleteApiWithUid,
        customApisWithUid,
        getYamlApi,
    } = config;

    // Modal state
    const [bulkActionModal, setBulkActionModal] = useState<BulkActionModalState>({
        isOpen: false,
        action: null,
        items: [],
    });

    // Progress state
    const [bulkProgress, setBulkProgress] = useState<BulkProgressState>({
        current: 0,
        total: 0,
        status: 'idle',
        results: [],
    });

    // Pause/resume refs — refs so the for-loop closure always sees current values
    const pausedRef = useRef(false);
    const resumeResolverRef = useRef<(() => void) | null>(null);

    /**
     * Open bulk action modal for delete
     */
    const openBulkDelete = useCallback((items: Resource[]): void => {
        setBulkActionModal({ isOpen: true, action: 'delete', items });
        setBulkProgress({ current: 0, total: items.length, status: 'idle', results: [] });
    }, []);

    /**
     * Open bulk action modal for restart (if supported)
     */
    const openBulkRestart = useCallback((items: Resource[]): void => {
        if (!restartApi) {
            Logger.warn('Restart not supported for this resource type', undefined, 'k8s');
            return;
        }
        setBulkActionModal({ isOpen: true, action: 'restart', items });
        setBulkProgress({ current: 0, total: items.length, status: 'idle', results: [] });
    }, [restartApi]);

    /**
     * Open bulk action modal for a custom action type
     */
    const openBulkCustomAction = useCallback((items: Resource[], actionType: string): void => {
        if (!customApis?.[actionType]) {
            Logger.warn(`No API configured for custom action: ${actionType}`, undefined, 'k8s');
            return;
        }
        setBulkActionModal({ isOpen: true, action: actionType, items });
        setBulkProgress({ current: 0, total: items.length, status: 'idle', results: [] });
    }, [customApis]);

    /**
     * Close bulk action modal and reset state
     */
    const closeBulkAction = useCallback((): void => {
        setBulkActionModal({ isOpen: false, action: null, items: [] });
        setBulkProgress({ current: 0, total: 0, status: 'idle', results: [] });
    }, []);

    /**
     * Pause bulk action — sets flag and will block before the next item
     */
    const pauseBulkAction = useCallback((): void => {
        pausedRef.current = true;
        setBulkProgress(prev => prev.status === 'inProgress' ? { ...prev, status: 'paused' } : prev);
        Logger.info('Bulk action paused', undefined, 'k8s');
    }, []);

    /**
     * Resume bulk action — unblocks the waiting loop
     */
    const resumeBulkAction = useCallback((): void => {
        pausedRef.current = false;
        setBulkProgress(prev => prev.status === 'paused' ? { ...prev, status: 'inProgress' } : prev);
        if (resumeResolverRef.current) {
            resumeResolverRef.current();
            resumeResolverRef.current = null;
        }
        Logger.info('Bulk action resumed', undefined, 'k8s');
    }, []);

    /**
     * The identity-checked API for an action, when there is one.
     */
    const checkedApiFor = useCallback((action: BulkActionType | null): UidApiFn | undefined => {
        if (action === 'delete') {
            if (deleteApiWithUid) return deleteApiWithUid;
            const kind = KIND_BY_RESOURCE_TYPE[resourceType.toLowerCase()];
            return kind
                ? (namespace: string, name: string, uid: string) => DeleteObjectWithUID(kind, namespace, name, uid)
                : undefined;
        }
        return action ? customApisWithUid?.[action] : undefined;
    }, [deleteApiWithUid, customApisWithUid, resourceType]);

    /**
     * Execute bulk action on items
     */
    const confirmBulkAction = useCallback(async (items: Resource[], delayMs: number = 0, targets?: k8s.BulkTarget[], signal?: AbortSignal): Promise<void> => {
        const action = bulkActionModal.action;
        const api = action === 'delete' ? deleteApi : action === 'restart' ? restartApi : customApis?.[action!];

        if (!api) {
            Logger.error(`No API configured for action: ${action}`, undefined, 'k8s');
            return;
        }

        pausedRef.current = false;
        resumeResolverRef.current = null;

        Logger.info(`Bulk ${action} started`, { resourceType, count: items.length, delayMs }, 'k8s');
        const history = bulkProgress.status === 'complete' ? bulkProgress.results : [];
        const attempt = (history[history.length - 1]?.attempt ?? 0) + 1;
        setBulkProgress({ current: 0, total: items.length, status: 'inProgress', results: history });

        const results: BulkActionResult[] = [];
        for (let i = 0; i < items.length; i++) {
            // Wait if paused
            if (signal?.aborted) break;
            if (pausedRef.current) {
                await new Promise<void>(resolve => {
                    const resume = () => {
                        signal?.removeEventListener('abort', resume);
                        resumeResolverRef.current = null;
                        resolve();
                    };
                    resumeResolverRef.current = resume;
                    signal?.addEventListener('abort', resume, { once: true });
                });
            }

            const item = items[i];
            const namespace = item.metadata?.namespace;
            const name = item.metadata?.name;

            if (!name) {
                Logger.error('Item missing name in metadata', { item }, 'k8s');
                continue;
            }

            if (signal?.aborted) break;
            try {
                const uid = selectedUid(item);
                const checkedApi = uid ? checkedApiFor(action) : undefined;
                if (targets) {
                    const target = targets[i];
                    if (!target || target.action !== action || target.uid !== uid || target.name !== name || target.namespace !== (namespace || '')) {
                        throw new Error('Selection changed since review');
                    }
                    await ApplyBulkTarget(target);
                } else if (checkedApi) {
                    await checkedApi(isNamespaced ? (namespace || '') : '', name, uid);
                } else if (isNamespaced) {
                    await (api as NamespacedApiFn)(namespace || '', name);
                } else {
                    await (api as ClusterScopedApiFn)(name);
                }
                results.push({ attempt, name, namespace: namespace || '', success: true, message: '' });
                Logger.info(`${resourceLabel} ${action}d`, { namespace, name }, 'k8s');
            } catch (err: any) {
                const errorMessage = err instanceof Error ? err.message : String(err);
                if (isReplacedError(err)) {
                    // The object under this name is not the one that was selected:
                    // the backend refused, nothing changed. Report it, keep going.
                    results.push({ attempt, name, namespace: namespace || '', success: false, skipped: true, message: errorMessage });
                    Logger.warn(`Skipped ${resourceLabel.toLowerCase()}: replaced since selected`, { namespace, name }, 'k8s');
                } else {
                    results.push({ attempt, name, namespace: namespace || '', success: false, message: errorMessage });
                    Logger.error(`Failed to ${action} ${resourceLabel.toLowerCase()}`, { namespace, name, error: err }, 'k8s');
                }
            }

            setBulkProgress(prev => ({ ...prev, current: i + 1, results: [...history, ...results] }));

            // Delay between items, not after the last one
            if (delayMs > 0 && i < items.length - 1) {
                await sleep(delayMs);
            }
        }

        setBulkProgress(prev => ({ ...prev, status: 'complete' }));
        Logger.info(`Bulk ${action} completed`, {
            resourceType,
            total: items.length,
            success: results.filter((r: any) => r.success).length,
            skipped: results.filter((r: any) => r.skipped).length,
            failed: results.filter((r: any) => !r.success && !r.skipped).length,
        }, 'k8s');
    }, [bulkProgress, bulkActionModal.action, deleteApi, restartApi, customApis, checkedApiFor, isNamespaced, resourceLabel, resourceType]);

    /**
     * Export YAML backup for items
     */
    const exportYaml = useCallback(async (items: Resource[], options: ExportYamlOptions = {}): Promise<void> => {
        const { onProgress, signal } = options;
        Logger.info('Exporting YAML backup', { resourceType, count: items.length }, 'k8s');

        const entries: app.YamlBackupEntry[] = [];
        for (let i = 0; i < items.length; i++) {
            if (signal?.aborted) break;

            const item = items[i];
            const namespace = item.metadata?.namespace;
            const name = item.metadata?.name;

            if (!name) {
                Logger.error('Item missing name in metadata', { item }, 'k8s');
                continue;
            }

            try {
                let yaml: string;
                if (isNamespaced) {
                    yaml = await (getYamlApi as (ns: string, n: string) => Promise<string>)(namespace || '', name);
                } else {
                    yaml = await (getYamlApi as (n: string) => Promise<string>)(name);
                }
                const entry = new app.YamlBackupEntry({
                    namespace: namespace || '',
                    name,
                    kind: resourceLabel,
                    yaml
                });
                entries.push(entry);
                Logger.info('Fetched YAML for backup', { namespace, name }, 'k8s');
            } catch (err: any) {
                const errorMessage = err instanceof Error ? err.message : String(err);
                Logger.error('Failed to get YAML for backup', { namespace, name, error: err }, 'k8s');
                const entry = new app.YamlBackupEntry({
                    namespace: namespace || '',
                    name,
                    kind: resourceLabel,
                    yaml: `# Failed to fetch YAML: ${errorMessage}`
                });
                entries.push(entry);
            }

            onProgress?.(i + 1, items.length);
        }

        if (entries.length === 0 || signal?.aborted) return;

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const filename = `${resourceType}-backup-${timestamp}.zip`;

        try {
            await SaveYamlBackup(entries, filename);
            Logger.info('YAML backup saved', { filename, partial: signal?.aborted }, 'k8s');
        } catch (err: any) {
            Logger.error('Failed to save YAML backup', { error: err }, 'k8s');
            if (err) {
                const errorMessage = err instanceof Error ? err.message : String(err);
                if (errorMessage !== '') {
                    Logger.error('Backup save failed', { error: errorMessage }, 'k8s');
                    if (signal) throw err;
                }
            }
        }
    }, [resourceType, resourceLabel, isNamespaced, getYamlApi]);

    // Pre-built props for <BulkActionModal {...bulkModalProps} action=".." actionLabel="..">
    const bulkModalProps: BulkModalProps = {
        kind: config.customResource ? 'CustomResource' : resourceType === 'helmreleases' ? 'HelmRelease'
            : resourceType === 'crds' ? 'CustomResourceDefinition' : KIND_BY_RESOURCE_TYPE[resourceType.toLowerCase()],
        customResource: config.customResource,
        isOpen: bulkActionModal.isOpen,
        onClose: closeBulkAction,
        items: bulkActionModal.items,
        onConfirm: confirmBulkAction,
        onPause: pauseBulkAction,
        onResume: resumeBulkAction,
        progress: bulkProgress,
    };

    return {
        // State
        bulkActionModal,
        bulkProgress,
        bulkModalProps,
        // Handlers
        openBulkDelete,
        openBulkRestart: restartApi ? openBulkRestart : undefined,
        openBulkCustomAction,
        closeBulkAction,
        confirmBulkAction,
        pauseBulkAction,
        resumeBulkAction,
        exportYaml,
        // Convenience: check if restart is supported
        supportsRestart: !!restartApi,
    };
}
