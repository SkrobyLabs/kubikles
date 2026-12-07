import { describe, expect, it } from 'vitest';
import { focusOwnsShortcut, isLinkShortcut, modalOpen, linkShortcutLabel } from './shortcut';
import { isMacPlatform } from '~/utils/platform';

const press = (over: Partial<Parameters<typeof isLinkShortcut>[0]>) => ({
    key: 'L', code: 'KeyL', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false, ...over,
});

describe('isLinkShortcut', () => {
    it('uses Cmd on macOS and Ctrl elsewhere', () => {
        expect(isLinkShortcut(press({ metaKey: true }), true)).toBe(true);
        expect(isLinkShortcut(press({ ctrlKey: true }), true)).toBe(false);
        expect(isLinkShortcut(press({ ctrlKey: true }), false)).toBe(true);
        expect(isLinkShortcut(press({ metaKey: true }), false)).toBe(false);
    });

    it('needs Shift and refuses Alt', () => {
        expect(isLinkShortcut(press({ metaKey: true, shiftKey: false }), true)).toBe(false);
        expect(isLinkShortcut(press({ metaKey: true, altKey: true }), true)).toBe(false);
    });

    it('follows the letter the layout types (Dvorak puts L where QWERTY has P)', () => {
        expect(isLinkShortcut(press({ metaKey: true, key: 'l', code: 'KeyP' }), true)).toBe(true);
        expect(isLinkShortcut(press({ metaKey: true, key: 'n', code: 'KeyL' }), true)).toBe(false);
    });

    it('takes the physical L key on a layout without Latin letters', () => {
        expect(isLinkShortcut(press({ ctrlKey: true, key: 'Д', code: 'KeyL' }), false)).toBe(true);
    });
});

describe('labels and focus', () => {
    it('labels the shortcut per platform', () => {
        expect(linkShortcutLabel(true)).toBe('⌘⇧L');
        expect(linkShortcutLabel(false)).toBe('Ctrl+Shift+L');
    });

    it('detects macOS from user agent data, platform or user agent', () => {
        expect(isMacPlatform({ userAgentData: { platform: 'macOS' } })).toBe(true);
        expect(isMacPlatform({ platform: 'MacIntel' })).toBe(true);
        expect(isMacPlatform({ platform: 'Win32' })).toBe(false);
        expect(isMacPlatform({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe(false);
        expect(isMacPlatform(null)).toBe(false);
    });

    it('leaves the chord to Monaco and terminals', () => {
        const el = (cls: string | null) => ({ closest: (sel: string) => (cls && sel.split(', ').includes(cls) ? {} : null) }) as unknown as Element;
        expect(focusOwnsShortcut(el('.monaco-editor'))).toBe(true);
        expect(focusOwnsShortcut(el('.xterm'))).toBe(true);
        expect(focusOwnsShortcut(el(null))).toBe(false);
        expect(focusOwnsShortcut(null)).toBe(false);
    });

    it('sees an open modal dialog', () => {
        expect(modalOpen({ querySelector: () => ({}) as Element })).toBe(true);
        expect(modalOpen({ querySelector: () => null })).toBe(false);
    });

    it('sees an open native dialog, which has no role attribute', () => {
        const only = (wanted: string) => ({
            querySelector: (selectors: string) => (selectors.split(',').map(s => s.trim()).includes(wanted) ? ({}) as Element : null),
        });
        expect(modalOpen(only('dialog[open]'))).toBe(true);
        expect(modalOpen(only('dialog'))).toBe(false);
    });
});
