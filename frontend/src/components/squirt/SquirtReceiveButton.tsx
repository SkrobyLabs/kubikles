import { useCallback, useRef, useState } from 'react';
import { ClipboardGetText } from 'wailsjs/runtime/runtime';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import { useNotification } from '~/context';
import { describeSquirt, parseSquirt, type Squirt } from '~/lib/squirt/codec';
import { followSquirt } from '~/lib/squirt/bus';
import { SHARE_SHORTCUT_LABEL } from './squirtUi';

type ClipState =
    | { status: 'idle' }
    | { status: 'checking' }
    | { status: 'valid'; squirt: Squirt }
    | { status: 'invalid'; message: string; broken: boolean };

/** A wand: the link opens "by magic", without a dialog. */
function WandIcon({ className }: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M4 20 14.5 9.5" />
            <path d="M13 8l3 3" />
            <path d="M18 2.5v3M16.5 4h3" />
            <path d="M20.5 9v2M19.5 10h2" />
            <path d="M10.5 3v2M9.5 4h2" />
        </svg>
    );
}

async function readClipboard(fromClick: boolean): Promise<string | null> {
    if (isInServerMode()) {
        // In a browser a read can prompt for permission: only read on hover once it is granted.
        if (!fromClick) {
            try {
                const perm = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
                if (perm.state !== 'granted') return null;
            } catch {
                return null;
            }
        }
        return navigator.clipboard.readText();
    }
    return ClipboardGetText();
}

/**
 * Receives a Kubikles link: hover it and it glows when the clipboard holds a link, click it and
 * Kubikles goes there. No dialog.
 */
export default function SquirtReceiveButton() {
    const { addNotification } = useNotification();
    const [clip, setClip] = useState<ClipState>({ status: 'idle' });
    const hovering = useRef(false);
    const checkSeq = useRef(0);

    const check = useCallback(async (fromClick: boolean): Promise<ClipState> => {
        const seq = ++checkSeq.current;
        let next: ClipState;
        try {
            const text = await readClipboard(fromClick);
            if (text === null) {
                next = { status: 'idle' };
            } else {
                const parsed = parseSquirt(text);
                next = parsed.ok
                    ? { status: 'valid', squirt: parsed.squirt }
                    : { status: 'invalid', message: parsed.message, broken: parsed.reason !== 'none' };
            }
        } catch {
            next = { status: 'invalid', message: 'Kubikles cannot read the clipboard.', broken: false };
        }
        if (seq === checkSeq.current && (hovering.current || fromClick)) setClip(next);
        return next;
    }, []);

    const onEnter = () => {
        hovering.current = true;
        setClip({ status: 'checking' });
        void check(false);
    };

    const onLeave = () => {
        hovering.current = false;
        checkSeq.current++;
        setClip({ status: 'idle' });
    };

    const onClick = async () => {
        const state = clip.status === 'valid' ? clip : await check(true);
        if (state.status === 'valid') {
            followSquirt(state.squirt);
            setClip({ status: 'idle' });
            return;
        }
        addNotification({
            type: state.status === 'invalid' && state.broken ? 'warning' : 'info',
            title: 'No Kubikles link to open',
            message: state.status === 'invalid' ? state.message : `Copy a Kubikles link first. To make one, point at something and press ${SHARE_SHORTCUT_LABEL}.`,
            duration: 6000,
        });
    };

    const title = clip.status === 'valid'
        ? `Open: ${describeSquirt(clip.squirt)}`
        : clip.status === 'invalid'
            ? clip.message
            : `Open the Kubikles link on the clipboard. To copy a link, point at something and press ${SHARE_SHORTCUT_LABEL}.`;

    const stateClass = clip.status === 'valid'
        ? 'kubikles-link-ready text-primary'
        : clip.status === 'invalid' && clip.broken
            ? 'text-amber-400 bg-amber-500/10'
            : 'text-gray-400 hover:text-white hover:bg-white/10';

    return (
        <button
            type="button"
            onMouseEnter={onEnter}
            onMouseLeave={onLeave}
            onFocus={onEnter}
            onBlur={onLeave}
            onClick={onClick}
            className={`p-1 rounded transition-colors ${stateClass}`}
            title={title}
            aria-label="Open Kubikles link from clipboard"
            data-testid="kubikles-link-receive"
        >
            <WandIcon className="h-3.5 w-3.5" />
        </button>
    );
}
