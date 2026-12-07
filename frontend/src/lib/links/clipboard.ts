/**
 * Clipboard access for Kubikles links, in the desktop app and in a browser (server mode).
 *
 * The desktop app uses the Wails runtime. A browser allows clipboard access only in a secure
 * context (HTTPS or localhost) and only during a user action, so the browser path writes a
 * ClipboardItem that holds a promise (the link is built after the key press) and falls back to
 * document.execCommand('copy') on a plain HTTP page.
 */

import { ClipboardGetText, ClipboardSetText } from 'wailsjs/runtime/runtime';
import { isInServerMode } from '~/lib/wailsjs-adapter/runtime/runtime';
import { MAX_CLIPBOARD_CHARS } from './codec';
import { isMacPlatform } from '~/utils/platform';

// macOS 26 and later can show a system alert when an app reads text that another app copied
// (the Wails runtime reads through a pbpaste child process). Hover checks start only after a
// click read worked once, so the alert never comes from a hover.
const HOVER_READS_KEY = 'kubikles_link_hover_reads';

function hoverReadsEnabled(): boolean {
    try {
        return localStorage.getItem(HOVER_READS_KEY) === '1';
    } catch {
        return false;
    }
}


export class ClipboardUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ClipboardUnavailableError';
    }
}

function copyWithCommand(text: string): boolean {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
        return document.execCommand('copy');
    } catch {
        return false;
    } finally {
        area.remove();
    }
}

/**
 * Writes text that is not known yet. Call it from the input event handler, before any await:
 * a browser allows the write only during the user action. When text rejects, the clipboard
 * keeps its content and the rejection reason is thrown.
 */
export async function writeClipboardLater(text: Promise<string>): Promise<void> {
    if (!isInServerMode()) {
        // The Wails runtime rejects when the write fails on macOS and Windows. On Linux it reports
        // no failure, so a failed write there shows as a copy that worked.
        await ClipboardSetText(await text);
        return;
    }
    const clip: Clipboard | undefined = navigator.clipboard;
    if (clip?.write && typeof ClipboardItem !== 'undefined') {
        let buildFailed = false;
        let buildError: unknown;
        const guarded = text.catch(err => {
            buildFailed = true;
            buildError = err;
            throw err;
        });
        try {
            await clip.write([new ClipboardItem({ 'text/plain': guarded.then(t => new Blob([t], { type: 'text/plain' })) })]);
            return;
        } catch (err) {
            if (buildFailed) throw buildError;
            // Older engines take no promise in a ClipboardItem: try the other ways.
        }
    }
    const value = await text;
    if (clip?.writeText) {
        try {
            await clip.writeText(value);
            return;
        } catch {
            // Fall through to the command.
        }
    }
    if (!copyWithCommand(value)) {
        throw new ClipboardUnavailableError('The browser does not let Kubikles write the clipboard. Open Kubikles over HTTPS or localhost.');
    }
}

/**
 * True when this browser page cannot read the clipboard at all (a plain HTTP page). Then a link
 * pasted into Kubikles is the only way to receive it.
 */
export function clipboardReadBlocked(): boolean {
    return isInServerMode() && !navigator.clipboard?.readText;
}

/** True when the clipboard can be read without asking the user (hover checks). */
export async function canReadClipboardQuietly(): Promise<boolean> {
    if (!isInServerMode()) return !isMacPlatform() || hoverReadsEnabled();
    if (!navigator.clipboard?.readText || !navigator.permissions?.query) return false;
    try {
        const perm = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
        return perm.state === 'granted';
    } catch {
        // Firefox and Safari do not know this permission name.
        return false;
    }
}

/**
 * The clipboard text, cut to MAX_CLIPBOARD_CHARS. Throws ClipboardUnavailableError when this
 * browser cannot read the clipboard at all (a plain HTTP page).
 */
export async function readClipboard(fromClick = false): Promise<string> {
    let text: string;
    if (!isInServerMode()) {
        text = (await ClipboardGetText()) ?? '';
        if (fromClick && text && isMacPlatform()) {
            try {
                localStorage.setItem(HOVER_READS_KEY, '1');
            } catch {
                // Hover checks stay off.
            }
        }
    } else {
        if (!navigator.clipboard?.readText) {
            throw new ClipboardUnavailableError('This browser does not let Kubikles read the clipboard on a plain HTTP page. Paste the link into the Kubikles window instead, or open Kubikles over HTTPS or localhost.');
        }
        try {
            text = await navigator.clipboard.readText();
        } catch (err: unknown) {
            if ((err as { name?: unknown } | null)?.name === 'NotAllowedError') {
                throw new ClipboardUnavailableError(document.hasFocus()
                    ? 'The browser did not allow Kubikles to read the clipboard.'
                    : 'Click in the Kubikles window first: the browser reads the clipboard only for the active window.');
            }
            throw err;
        }
    }
    return text.length > MAX_CLIPBOARD_CHARS ? text.slice(0, MAX_CLIPBOARD_CHARS) : text;
}
