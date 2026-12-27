import React, { useCallback, useEffect, useRef } from 'react';
import { EvictPod, EvictPodWithUID, GetPodEvictionInfo } from 'wailsjs/go/app/App';
import { useK8s, useNotification, useUI } from '~/context';
import type { K8sPod } from '~/types/k8s';
import { isReplacedError, selectedUid } from '~/utils/checkedDelete';
import Logger from '~/utils/Logger';

type Ownership = { category: string; ownerKind?: string; ownerName?: string };

/** All single-pod entry points review the same owner, scope and expected outcome.
 * A slower review must not replace the latest target or cross context changes. */
export function usePodEviction() {
    const { currentContext } = useK8s();
    const { openModal, closeModal } = useUI();
    const { addNotification } = useNotification();
    const generation = useRef(0);
    useEffect(() => () => { generation.current++; }, [currentContext]);

    return useCallback(async (pod: K8sPod) => {
        const namespace = pod.metadata?.namespace;
        const name = pod.metadata?.name;
        if (!currentContext || !namespace || !name) return;
        const token = ++generation.current;
        const uid = selectedUid(pod);
        let info: Ownership;
        try {
            info = await GetPodEvictionInfo(namespace, name);
            if (!['killable', 'daemon', 'reschedulable'].includes(info?.category)) throw new Error('Could not verify the pod owner.');
        } catch (err) {
            if (generation.current !== token) return;
            Logger.error('Failed to get pod eviction info', err, 'k8s');
            addNotification({ type: 'error', title: 'Failed to get eviction info', message: String(err) });
            return;
        }
        if (generation.current !== token) return;

        const owner = info.ownerKind ? `${info.ownerKind}/${info.ownerName}` : '';
        const blocked = info.category === 'daemon';
        const kill = info.category === 'killable';
        const action = kill ? 'Kill' : 'Evict';
        openModal({
            title: blocked ? `Cannot Evict "${name}"` : `${action} Pod "${name}"?`,
            content: (
                <div className="space-y-2">
                    <p className="font-medium">{currentContext} · {namespace}/{name}</p>
                    {owner && <p>Managed by {owner}</p>}
                    {blocked ? <p>This pod is tied to its node. Eviction cannot move it to another node.</p>
                        : kill ? <p className="text-red-400">This stops the pod. {owner
                            ? 'A replacement is not guaranteed. Check the controller and retry policy before continuing.'
                            : 'This standalone pod has no controller to replace it.'}</p>
                        : <p>The controller can create a replacement. Placement on a different node depends on scheduling constraints.</p>}
                    {!blocked && <p className="text-xs text-gray-400">
                        Kubernetes checks disruption budgets.{uid ? ` Selected UID · ${uid}` : ' The selected row has no UID. This action targets the pod by name.'}
                    </p>}
                </div>
            ),
            confirmText: action,
            confirmStyle: 'danger',
            onConfirm: blocked ? undefined : async () => {
                closeModal();
                if (generation.current !== token) {
                    addNotification({ type: 'warning', message: 'Selection changed. Review the pod again before eviction.' });
                    return;
                }
                ++generation.current;
                Logger.info('Action: Evict Pod', { namespace, name, context: currentContext }, 'k8s');
                try {
                    await (uid ? EvictPodWithUID(namespace, name, uid) : EvictPod(namespace, name));
                    addNotification({ type: 'success', message: `Pod "${name}" evicted` });
                } catch (err) {
                    const replaced = isReplacedError(err);
                    if (!replaced) Logger.error('Pod eviction failed', err, 'k8s');
                    addNotification({ type: replaced ? 'warning' : 'error', title: 'Pod not evicted', message: String(err) });
                }
            },
        });
    }, [currentContext, openModal, closeModal, addNotification]);
}
