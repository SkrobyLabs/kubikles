/**
 * Base62 (0-9, A-Z, a-z) for the squirt payload. Only letters and digits, so one double-click
 * selects the whole squirt in editors and chat apps. The payload never starts with a zero byte
 * (its first byte is the format version), so the big-endian number is unambiguous.
 */

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = 62n;

const VALUE: Record<string, bigint> = {};
for (let i = 0; i < ALPHABET.length; i++) VALUE[ALPHABET[i]] = BigInt(i);

export function encodeBase62(bytes: Uint8Array): string {
    if (bytes.length === 0) return '';
    if (bytes[0] === 0) throw new Error('base62: leading zero byte');
    let n = 0n;
    for (const b of bytes) n = (n << 8n) | BigInt(b);
    let out = '';
    while (n > 0n) {
        out = ALPHABET[Number(n % BASE)] + out;
        n /= BASE;
    }
    return out;
}

export function decodeBase62(text: string): Uint8Array {
    if (text.length === 0) return new Uint8Array(0);
    let n = 0n;
    for (const ch of text) {
        const v = VALUE[ch];
        if (v === undefined) throw new Error(`base62: invalid character ${JSON.stringify(ch)}`);
        n = n * BASE + v;
    }
    const out: number[] = [];
    while (n > 0n) {
        out.push(Number(n & 0xffn));
        n >>= 8n;
    }
    return Uint8Array.from(out.reverse());
}
