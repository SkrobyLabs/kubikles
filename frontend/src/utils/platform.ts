/** Platform facts the UI needs (keyboard shortcuts and their labels). */

interface NavigatorLike {
    platform?: string;
    userAgent?: string;
    userAgentData?: { platform?: string };
}

function hostNavigator(): NavigatorLike | null {
    return typeof navigator === 'undefined' ? null : (navigator as NavigatorLike);
}

/** True on macOS and iOS: shortcuts use Cmd there and Ctrl elsewhere. null means no browser. */
export function isMacPlatform(nav: NavigatorLike | null = hostNavigator()): boolean {
    if (!nav) return false;
    const name = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
    return /mac|iphone|ipad|ios/i.test(name);
}

/** WebView2 exposes Windows through User-Agent Client Hints or Win32. */
export function isWindowsPlatform(nav: NavigatorLike | null = hostNavigator()): boolean {
    if (!nav) return false;
    return /^(win32|win64|windows)|\bWindows NT\b/i.test(nav.userAgentData?.platform || nav.platform || nav.userAgent || '');
}
