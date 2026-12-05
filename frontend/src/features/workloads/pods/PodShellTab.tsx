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
 * opened waits for a Connect click before it starts the shell. linkIntent is the intent of that
 * link; the opener takes it when it opens the tab (see takePendingIntent).
 */
const PodShellTab = ({ namespace, pod, containers = [], context, linkIntent }: any) => {
    const names: string[] = containers.map(getContainerName);

    // A link can name the container; it must be one of this pod's containers.
    function fromIntent(intent: LinkIntent | undefined): ShellState {
        const linked = intent?.container && names.includes(intent.container) ? intent.container : '';
        const container = linked || (names.length === 1 ? names[0] : '');
        return { container, step: !container ? 'selecting' : intent?.confirm ? 'confirm' : 'connected' };
    }

    // A link to the open tab: another container needs a click again; the same one stays. A
    // running shell stays too: a banner offers the other container, so a link never ends a session.
    function applyIntent(intent: LinkIntent): void {
        const next = fromIntent(intent);
        if (next.step === 'selecting') return;
        if (shell.step === 'connected') {
            setSwitchTo(next.container === shell.container ? null : next.container);
            return;
        }
        setShell(next);
    }

    const opened = useLinkIntent(context ? intentKey(context, 'shell', namespace, pod) : null, applyIntent);
    const [shell, setShell] = useState<ShellState>(() => fromIntent(linkIntent ?? opened));
    // The container a link asked for while a shell runs in another one.
    const [switchTo, setSwitchTo] = useState<string | null>(null);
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

    // One wrapper whether the banner shows or not: a change of tree shape would remount the
    // terminal and end its session.
    return (
        <div className="flex h-full flex-col">
            {switchTo && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs text-text" role="status" data-testid="kubikles-link-switch">
                <span>
                    A Kubikles link asks for a shell in container <span className="font-mono">{switchTo}</span>. Connecting ends the shell in <span className="font-mono">{shell.container}</span>.
                </span>
                <button
                    type="button"
                    className="rounded bg-primary px-2 py-0.5 text-white hover:opacity-90"
                    onClick={() => {
                        setShell({ container: switchTo, step: 'connected' });
                        setSwitchTo(null);
                    }}
                >
                    Connect to {switchTo}
                </button>
                <button type="button" className="rounded border border-border px-2 py-0.5 hover:bg-white/10" onClick={() => setSwitchTo(null)}>
                    Keep this shell
                </button>
            </div>}
            <div className="min-h-0 flex-1">
                <Terminal
                    key={shell.container}
                    namespace={namespace}
                    pod={pod}
                    container={shell.container}
                    context={context}
                />
            </div>
        </div>
    );
};

export default PodShellTab;
