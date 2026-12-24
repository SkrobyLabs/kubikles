import { describe, expect, it } from 'vitest';
import { hexToRgbTriplet, primaryActionColors } from './themeColors';

describe('theme colors', () => {
    it('converts hex colors to Tailwind channels and rejects malformed overrides', () => {
        expect(hexToRgbTriplet('#A0f')).toBe('170 0 255');
        expect(hexToRgbTriplet('007acc')).toBe('0 122 204');
        expect(hexToRgbTriplet('zzzzzz')).toBeNull();
        expect(hexToRgbTriplet('')).toBeNull();
    });

    it.each([
        ['#007acc', '#fff'], ['#268bd2', '#000'], ['#2aa198', '#000'],
        ['#d4a056', '#000'], ['#5b8a5e', '#000'], ['#1a1a8c', '#fff'],
        ['#767676', '#fff'], ['#777', '#000'],
    ])('keeps primary labels legible on %s at rest and on hover', (background, text) => {
        const action = primaryActionColors(background);
        expect(action.text).toBe(text);
        const rgb = hexToRgbTriplet(background)!.split(' ').map(Number);
        const hover = action.hover.slice(4, -1).split(' ').map(Number);
        expect(hover).toHaveLength(3);
        expect(hover.every((value, i) => text === '#fff' ? value <= rgb[i] : value >= rgb[i])).toBe(true);
    });
});
