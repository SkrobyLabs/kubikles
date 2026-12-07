/**
 * The keyboard shortcut that copies a Kubikles link: Cmd+Shift+L on macOS, Ctrl+Shift+L
 * elsewhere ("L" for link).
 */

import { isMacPlatform } from '~/utils/platform';

export interface ShortcutEvent {
    key: string;
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
}

/**
 * True for the link shortcut. The letter is the one the layout types, so it is the L key on
 * QWERTY, Dvorak and Colemak alike. A layout without Latin letters (Cyrillic, Greek) types
 * another character there, so the physical L key counts too.
 */
export function isLinkShortcut(e: ShortcutEvent, mac: boolean = isMacPlatform()): boolean {
    const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || !e.shiftKey || e.altKey) return false;
    const key = e.key.length === 1 ? e.key.toLowerCase() : '';
    if (/^[a-z]$/.test(key)) return key === 'l';
    return e.code === 'KeyL';
}

export function linkShortcutLabel(mac: boolean = isMacPlatform()): string {
    return mac ? '⌘⇧L' : 'Ctrl+Shift+L';
}

/** The link shortcut as text for this platform. */
export const LINK_SHORTCUT_LABEL = linkShortcutLabel();

/**
 * True when the keyboard focus is in a widget that owns this chord: Monaco uses it to select
 * all matches, and a terminal passes keys to the shell.
 */
export function focusOwnsShortcut(active: Element | null): boolean {
    return !!active?.closest?.('.monaco-editor, .xterm');
}

/**
 * True while a modal dialog is open: a link then would describe what is behind it. A native
 * <dialog> has no role attribute, so its open attribute marks it.
 */
export function modalOpen(doc: Pick<Document, 'querySelector'>): boolean {
    return !!doc.querySelector('[aria-modal="true"], [role="dialog"], [role="alertdialog"], dialog[open]');
}
