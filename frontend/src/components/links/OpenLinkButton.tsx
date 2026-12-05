import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { describeLink, parseLink, type LinkSpec } from '~/lib/links/codec';
import { canReadClipboardQuietly, readClipboard } from '~/lib/links/clipboard';
import { isFollowing, requestOpenFromClipboard, subscribeFollowing } from '~/lib/links/bus';
import { SHARE_SHORTCUT_LABEL } from '~/lib/links/shortcut';

/** A new hover within this time shows the last result instead of reading the clipboard again. */
const CHECK_REUSE_MS = 500;

type ClipState =
    | { status: 'idle' }
    /** The clipboard cannot be read without a click (a browser without the permission). */
    | { status: 'unknown' }
    | { status: 'empty' }
    | { status: 'valid'; link: LinkSpec }
    | { status: 'newer'; message: string }
    | { status: 'broken'; message: string };

const COPY_HINT = `To copy a link, point at something and press ${SHARE_SHORTCUT_LABEL}.`;

function stateText(clip: ClipState, busy: boolean): string {
    if (busy) return 'Opening a Kubikles link. Use Cancel on its notice to stop.';
    switch (clip.status) {
        case 'valid':
            return `Open: ${describeLink(clip.link)}`;
        case 'empty':
            return `The clipboard holds no Kubikles link. ${COPY_HINT}`;
        case 'newer':
        case 'broken':
            return clip.message;
        default:
            return `Open the Kubikles link in the clipboard. ${COPY_HINT}`;
    }
}

/** A wand: the link opens "by magic", without a dialog. Sparkles show a link that is ready. */
function WandIcon({ sparkles, broken }: { sparkles: boolean; broken: boolean }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
            <path d="M4 20 14.5 9.5" />
            <path d="M13 8l3 3" />
            {sparkles && (
                <g fill="currentColor">
                    <path d="M18 2.5v3M16.5 4h3" />
                    <path d="M20.5 9v2M19.5 10h2" />
                    <path d="M10.5 3v2M9.5 4h2" />
                </g>
            )}
            {broken && <path d="M17 17l4 4M21 17l-4 4" />}
        </svg>
    );
}

function Spinner() {
    return (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth={2} strokeDasharray="42 14" strokeLinecap="round" />
        </svg>
    );
}

/**
 * Receives a Kubikles link: hover or focus it and it glows when the clipboard holds a link; click
 * it and Kubikles goes there. No dialog. The click reads the clipboard again, so it opens what
 * the clipboard holds then, not what it held at hover.
 */
export default function OpenLinkButton() {
    const [clip, setClip] = useState<ClipState>({ status: 'idle' });
    const busy = useSyncExternalStore(subscribeFollowing, isFollowing);
    const hovered = useRef(false);
    const focused = useRef(false);
    const seq = useRef(0);
    const last = useRef<{ at: number; state: ClipState } | null>(null);
    const descriptionId = useId();

    const active = () => hovered.current || focused.current;

    const check = async () => {
        const now = Date.now();
        if (last.current && now - last.current.at < CHECK_REUSE_MS) {
            setClip(last.current.state);
            return;
        }
        const mine = ++seq.current;
        let next: ClipState;
        try {
            if (!(await canReadClipboardQuietly())) {
                next = { status: 'unknown' };
            } else {
                const parsed = parseLink(await readClipboard());
                if (parsed.ok) next = { status: 'valid', link: parsed.link };
                else if (parsed.reason === 'none') next = { status: 'empty' };
                else if (parsed.reason === 'newer') next = { status: 'newer', message: parsed.message };
                else next = { status: 'broken', message: parsed.message };
            }
        } catch {
            next = { status: 'unknown' };
        }
        if (mine !== seq.current) return;
        last.current = { at: Date.now(), state: next };
        if (active()) setClip(next);
    };

    const enter = (which: 'hover' | 'focus') => {
        const was = active();
        if (which === 'hover') hovered.current = true;
        else focused.current = true;
        if (!was) void check();
    };

    const leave = (which: 'hover' | 'focus') => {
        if (which === 'hover') hovered.current = false;
        else focused.current = false;
        if (active()) return;
        seq.current++;
        setClip({ status: 'idle' });
    };

    const onClick = () => {
        if (busy) return;
        last.current = null;
        setClip({ status: 'idle' });
        requestOpenFromClipboard();
    };

    const text = stateText(clip, busy);
    const stateClass = busy
        ? 'text-primary'
        : clip.status === 'valid'
            ? 'kubikles-link-ready'
            : clip.status === 'broken'
                ? 'kubikles-link-broken'
                : 'text-gray-300 hover:text-white hover:bg-white/10';

    return (
        <button
            type="button"
            onMouseEnter={() => enter('hover')}
            onMouseLeave={() => leave('hover')}
            // Only keyboard focus reads the clipboard: the window getting focus back must not.
            onFocus={e => { if (e.currentTarget.matches?.(':focus-visible')) enter('focus'); }}
            onBlur={() => leave('focus')}
            onClick={onClick}
            className={`p-1 rounded transition-colors ${stateClass}`}
            title={text}
            aria-label="Open Kubikles link from clipboard"
            aria-describedby={descriptionId}
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            data-clip-state={busy ? 'busy' : clip.status}
            data-testid="kubikles-link-receive"
        >
            {busy ? <Spinner /> : <WandIcon sparkles={clip.status === 'valid'} broken={clip.status === 'broken'} />}
            <span id={descriptionId} className="sr-only">{text}</span>
        </button>
    );
}
