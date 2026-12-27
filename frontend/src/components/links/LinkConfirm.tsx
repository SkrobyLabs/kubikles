import { LinkIcon } from '@heroicons/react/24/outline';

interface LinkConfirmProps {
    /** What connecting starts: a shell or the file browser. */
    action: 'shell' | 'files';
    helperAllowed?: boolean;
    children?: React.ReactNode;
    linked?: boolean;
    uid?: string;
    disabled?: boolean;
    namespace: string;
    pod: string;
    container: string;
    context?: string;
    onConfirm: () => void;
    /** Shown when the pod has more containers. */
    onChooseContainer?: () => void;
}

/**
 * The Connect step of a shell or files tab that a Kubikles link opened. A link can come from
 * anyone, so the tab waits for a click before it runs a command in the pod. It is part of the
 * tab, not a dialog.
 */
export default function LinkConfirm({ action, helperAllowed, namespace, pod, container, context, onConfirm, onChooseContainer, linked = true, uid, disabled, children }: LinkConfirmProps) {
    const what = action === 'shell' ? 'start a shell in' : 'browse the files of';
    return (
        <div className="flex h-full items-start justify-center overflow-auto p-5" data-testid="kubikles-link-confirm">
            <div className="max-w-md space-y-3 text-sm text-text">
                <p className="flex items-center gap-2 font-medium">
                    <LinkIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {linked ? 'Opened from a Kubikles link' : 'Review connection'}
                </p>
                <p className="text-text">
                    Connect to {what} container <span className="font-mono text-text">{container}</span> of
                    pod <span className="font-mono text-text">{namespace}/{pod}</span>
                    {context ? <> in context <span className="font-mono text-text">{context}</span></> : null}.
                </p>
                {uid && <p className="inspection-message">Pod UID <code>{uid}</code></p>}
                {children}
                {action === 'files' && helperAllowed && (
                    <p className="text-text">
                        If file tools are missing, connecting can add an ephemeral BusyBox container
                        with the selected container’s volume mounts.
                    </p>
                )}
                <div className="flex gap-2">
                    {/* The tab was just opened for this; the focus is on the button that it waits for. */}
                    {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                    <button type="button" autoFocus disabled={disabled} onClick={onConfirm} className="rounded bg-primary px-3 py-1.5 text-white hover:opacity-90">
                        Connect
                    </button>
                    {onChooseContainer && (
                        <button type="button" onClick={onChooseContainer} className="rounded border border-border px-3 py-1.5 hover:bg-white/10">
                            Choose another container
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
