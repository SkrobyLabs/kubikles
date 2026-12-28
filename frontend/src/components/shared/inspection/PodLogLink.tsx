import React from 'react';
import { useK8s, useUI } from '~/context';
import { DeferredLogViewer } from '../log-viewer';
import { readNamed } from './readNamed';

export function PodLogLink({ item, namespace, name, uid, container, previous = false, at, label }: {
    item?: any; namespace?: string; name?: string; uid?: string; container?: string;
    previous?: boolean; at?: number; label?: string;
}) {
    const { currentContext } = useK8s();
    const { openTab } = useUI();
    const target = { kind: 'Pod', namespace: namespace || item?.metadata?.namespace, name: name || item?.metadata?.name,
        uid: uid || item?.metadata?.uid };
    if (!target.namespace || !target.name) return null;
    return <button className="inspection-link" type="button" onClick={() => openTab({
        id: ['pod-logs', currentContext, target.namespace, target.name, target.uid, container, previous, at].join('/'),
        title: target.name, context: currentContext, keepAlive: true, actionLabel: previous ? 'Previous logs' : 'Logs',
        resourceMeta: target,
        content: <DeferredLogViewer tabContext={currentContext} resolve={async () => {
            const pod = await readNamed(target);
            const containers: string[] = [...(pod.spec?.containers || []), ...(pod.spec?.initContainers || []),
                ...(pod.spec?.ephemeralContainers || [])].map(c => c.name);
            if (container && !containers.includes(container)) throw new Error('Container is no longer present on this pod.');
            if (!containers.length) throw new Error('No containers available on this pod.');
            if (container) containers.unshift(...containers.splice(containers.indexOf(container), 1));
            return { ...target, pod: target.name, containers, siblingPods: [target.name],
                podContainerMap: { [target.name]: containers }, uid: pod.metadata?.uid,
                podCreationTime: pod.metadata?.creationTimestamp, previous, at };
        }} />,
    })}>{label || (previous ? 'Previous logs' : at ? 'Logs at this time' : 'Logs')}</button>;
}
