import React from 'react';
import PortForwardDialog from '~/features/portforwards/PortForwardDialog';

export default function ServicePortForwardDialog({ open, onOpenChange, service, servicePort, currentContext, existingConfig }: {
    open: boolean; onOpenChange: (open: boolean) => void; service: any; servicePort: any; currentContext: string; existingConfig?: any;
}) {
    if (!open || !service || !servicePort) return null;
    const remotePort = servicePort.port;
    const { name: resourceName, namespace } = service.metadata;
    return <PortForwardDialog open onOpenChange={onOpenChange} currentContext={currentContext} config={existingConfig}
        target={{ resourceName, namespace, resourceType: 'service', remotePort, label: resourceName + ':' + (servicePort.name || remotePort) }} />;
}
