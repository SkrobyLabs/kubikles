// Built-in and user themes supply hex colors. The gray palette and borders
// need space-separated RGB channels for Tailwind opacity modifiers.
function channels(color: string): number[] | null {
    if (!/^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return null;
    const hex = color.replace(/^#/, '');
    const full = hex.length === 3 ? [...hex].map(digit => digit + digit).join('') : hex;
    return [0, 2, 4].map(offset => Number.parseInt(full.slice(offset, offset + 2), 16));
}

export function hexToRgbTriplet(color: string): string | null {
    return channels(color)?.join(' ') ?? null;
}

function luminance(rgb: number[]) {
    const [red, green, blue] = rgb.map(channel => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// Links and selected labels sit on the surface or its 10% accent tint.
// Keep the theme color if readable, otherwise move it toward the theme text.
export function accentTextColor(primary: string, surface: string, text: string): string {
    const accent = channels(primary), base = channels(surface), ink = channels(text);
    if (!accent || !base || !ink) return primary;
    const tint = base.map((value, i) => Math.round(value * 0.9 + accent[i] * 0.1));
    const backgrounds = [luminance(base), luminance(tint)];
    for (let step = 0; step < 10; step++) {
        const rgb = accent.map((value, i) => Math.round(value + (ink[i] - value) * step / 10));
        const fg = luminance(rgb);
        if (backgrounds.every(bg => (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 4.5)) {
            return step ? `rgb(${rgb.join(' ')})` : primary;
        }
    }
    return text;
}

// Keep the default white label where it meets WCAG text contrast. Lighter
// accents need dark text. Move the hover background away from the label.
export function primaryActionColors(primary: string) {
    const rgb = channels(primary);
    if (!rgb) return { text: '#fff', hover: primary };
    const white = 1.05 / (luminance(rgb) + 0.05) >= 4.5;
    const hover = rgb.map(channel => Math.round(channel * 0.86 + (white ? 0 : 255 * 0.14)));
    return { text: white ? '#fff' : '#000', hover: 'rgb(' + hover.join(' ') + ')' };
}
