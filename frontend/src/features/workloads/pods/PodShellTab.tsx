import React, { useState } from 'react';
import { LazyTerminal as Terminal } from '~/components/lazy';
import ContainerSelector from '~/components/shared/ContainerSelector';
import { takePendingContainer, useTabShareState } from '~/lib/squirt/openers';

/**
 * Get container name from container (supports both string and object format)
 */
const getContainerName = (container: any) => {
    return typeof container === 'object' ? container.name : container;
};

/**
 * Pod shell tab with inline container selection.
 * Shows container selector when multiple containers are available.
 */
const PodShellTab = ({ namespace, pod, containers = [], context }: any) => {
    // A Kubikles link can name the container; it must be one of this pod's containers.
    const [linked] = useState(() => {
        const name = takePendingContainer('shell', namespace, pod);
        return name && containers.some((c: any) => getContainerName(c) === name) ? name : '';
    });
    // If only one container (or a link names one), go straight to terminal
    const [state, setState] = useState(containers.length > 1 && !linked ? 'selecting' : 'connected');
    const [selectedContainer, setSelectedContainer] = useState(
        linked || (containers.length === 1 ? getContainerName(containers[0]) : '')
    );
    useTabShareState({ container: selectedContainer || undefined });

    const handleContainerSelect = (containerName: any) => {
        setSelectedContainer(containerName);
        setState('connected');
    };

    if (state === 'selecting') {
        return (
            <ContainerSelector
                containers={containers}
                podName={pod}
                title="Select Container"
                description={<>Choose a container to open shell in <span className="font-medium text-foreground">{pod}</span></>}
                onSelect={handleContainerSelect}
            />
        );
    }

    return (
        <Terminal
            namespace={namespace}
            pod={pod}
            container={selectedContainer}
            context={context}
        />
    );
};

export default PodShellTab;
