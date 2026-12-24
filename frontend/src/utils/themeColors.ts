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

// Keep the default white label where it meets WCAG text contrast. Lighter
// accents need dark text. Move the hover background away from the label.
export function primaryActionColors(primary: string) {
    const rgb = channels(primary);
    if (!rgb) return { text: '#fff', hover: primary };
    const [red, green, blue] = rgb.map(channel => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    const white = 1.05 / (luminance + 0.05) >= 4.5;
    const hover = rgb.map(channel => Math.round(channel * 0.86 + (white ? 0 : 255 * 0.14)));
    return { text: white ? '#fff' : '#000', hover: 'rgb(' + hover.join(' ') + ')' };
}
