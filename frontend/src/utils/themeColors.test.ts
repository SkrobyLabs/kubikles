import { describe, expect, it } from 'vitest';
import { accentTextColor, hexToRgbTriplet, primaryActionColors } from './themeColors';

describe('theme colors', () => {
    it('converts hex colors to Tailwind channels and rejects malformed overrides', () => {
        expect(hexToRgbTriplet('#A0f')).toBe('170 0 255');
        expect(hexToRgbTriplet('007acc')).toBe('0 122 204');
        expect(hexToRgbTriplet('zzzzzz')).toBeNull();
        expect(hexToRgbTriplet('')).toBeNull();
    });

    it('adjusts Classic Dark labels independently of the button and preserves legible themes', () => {
        expect(accentTextColor('#007acc', '#252526', '#ccc')).toBe('rgb(82 155 204)');
        expect(accentTextColor('#244ed0', '#fff', '#192439')).toBe('#244ed0');
        expect(accentTextColor('#87acff', '#172234', '#e7edf8')).toBe('#87acff');
        expect(accentTextColor('#f7d28d', '#fff', '#151515')).toBe('rgb(111 97 69)');
        expect(accentTextColor('currentColor', '#fff', '#333')).toBe('currentColor');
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
