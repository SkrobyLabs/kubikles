import React from 'react';
import PortForwardDialog from '~/features/portforwards/PortForwardDialog';

export default function PodPortForwardDialog({ open, onOpenChange, pod, containerPort, currentContext, existingConfig }: {
    open: boolean; onOpenChange: (open: boolean) => void; pod: any; containerPort: any; currentContext: string; existingConfig?: any;
}) {
    if (!open || !pod || !containerPort) return null;
    const remotePort = containerPort.containerPort;
    const { name: resourceName, namespace } = pod.metadata;
    return <PortForwardDialog open onOpenChange={onOpenChange} currentContext={currentContext} config={existingConfig}
        target={{ resourceName, namespace, resourceType: 'pod', remotePort, label: resourceName + ':' + (containerPort.name || remotePort) }} />;
}
