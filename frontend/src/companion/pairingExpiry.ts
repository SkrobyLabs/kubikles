const day = 24 * 60 * 60 * 1000

// The browser can discard its cookie before the desktop pairing is revoked.
// This is the last lifetime requested by Kubikles, not a server-side timeout.
export function pairingCookieDays(expiresAt?: string | Date, now = Date.now()) {
  if (!expiresAt) return undefined
  const remaining = Math.ceil((new Date(expiresAt).getTime() - now) / day)
  return remaining <= 14 ? Math.max(0, remaining) : undefined
}
