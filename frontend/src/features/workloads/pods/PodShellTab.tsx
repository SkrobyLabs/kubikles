import React, { useState } from 'react';
import { LazyTerminal as Terminal } from '~/components/lazy';
import ContainerSelector from '~/components/shared/ContainerSelector';
import LinkConfirm from '~/components/links/LinkConfirm';
import { intentKey, useLinkIntent, useTabLink, type LinkIntent } from '~/lib/links/openers';

/**
 * Get container name from container (supports both string and object format)
 */
const getContainerName = (container: any) => {
    return typeof container === 'object' ? container.name : container;
};

type ShellStep = 'selecting' | 'confirm' | 'connected';

interface ShellState {
    container: string;
    step: ShellStep;
}

/**
 * Pod shell tab with inline container selection.
 * Shows container selector when multiple containers are available. A tab that a Kubikles link
 * opened waits for a Connect click before it starts the shell.
 */
const PodShellTab = ({ namespace, pod, containers = [], context }: any) => {
    const names: string[] = containers.map(getContainerName);

    // A link can name the container; it must be one of this pod's containers.
    function fromIntent(intent: LinkIntent | undefined): ShellState {
        const linked = intent?.container && names.includes(intent.container) ? intent.container : '';
        const container = linked || (names.length === 1 ? names[0] : '');
        return { container, step: !container ? 'selecting' : intent?.confirm ? 'confirm' : 'connected' };
    }

    // A link to the open tab: another container needs a click again; the same one stays.
    function applyIntent(intent: LinkIntent): void {
        const next = fromIntent(intent);
        setShell(prev => (next.step === 'selecting' || (next.container === prev.container && prev.step === 'connected') ? prev : next));
    }

    const opened = useLinkIntent(context ? intentKey(context, 'shell', namespace, pod) : null, applyIntent);
    const [shell, setShell] = useState<ShellState>(() => fromIntent(opened));
    useTabLink({ container: shell.container || undefined });

    const handleContainerSelect = (containerName: any) => {
        setShell({ container: containerName, step: 'connected' });
    };

    if (shell.step === 'selecting') {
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

    if (shell.step === 'confirm') {
        return (
            <LinkConfirm
                action="shell"
                namespace={namespace}
                pod={pod}
                container={shell.container}
                context={context}
                onConfirm={() => setShell(prev => ({ ...prev, step: 'connected' }))}
                onChooseContainer={names.length > 1 ? () => setShell(prev => ({ ...prev, step: 'selecting' })) : undefined}
            />
        );
    }

    return (
        <Terminal
            namespace={namespace}
            pod={pod}
            container={shell.container}
            context={context}
        />
    );
};

export default PodShellTab;
