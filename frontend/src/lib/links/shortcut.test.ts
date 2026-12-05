import { describe, expect, it } from 'vitest';
import { focusOwnsShortcut, isShareShortcut, modalOpen, shareShortcutLabel } from './shortcut';
import { isMacPlatform } from '~/utils/platform';

const press = (over: Partial<Parameters<typeof isShareShortcut>[0]>) => ({
    key: 'L', code: 'KeyL', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false, ...over,
});

describe('isShareShortcut', () => {
    it('uses Cmd on macOS and Ctrl elsewhere', () => {
        expect(isShareShortcut(press({ metaKey: true }), true)).toBe(true);
        expect(isShareShortcut(press({ ctrlKey: true }), true)).toBe(false);
        expect(isShareShortcut(press({ ctrlKey: true }), false)).toBe(true);
        expect(isShareShortcut(press({ metaKey: true }), false)).toBe(false);
    });

    it('needs Shift and refuses Alt', () => {
        expect(isShareShortcut(press({ metaKey: true, shiftKey: false }), true)).toBe(false);
        expect(isShareShortcut(press({ metaKey: true, altKey: true }), true)).toBe(false);
    });

    it('follows the letter the layout types (Dvorak puts L where QWERTY has P)', () => {
        expect(isShareShortcut(press({ metaKey: true, key: 'l', code: 'KeyP' }), true)).toBe(true);
        expect(isShareShortcut(press({ metaKey: true, key: 'n', code: 'KeyL' }), true)).toBe(false);
    });

    it('takes the physical L key on a layout without Latin letters', () => {
        expect(isShareShortcut(press({ ctrlKey: true, key: 'Д', code: 'KeyL' }), false)).toBe(true);
    });
});

describe('labels and focus', () => {
    it('labels the shortcut per platform', () => {
        expect(shareShortcutLabel(true)).toBe('⌘⇧L');
        expect(shareShortcutLabel(false)).toBe('Ctrl+Shift+L');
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
});
