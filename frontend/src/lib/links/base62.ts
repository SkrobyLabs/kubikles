/**
 * Base62 (0-9, A-Z, a-z) for the link payload. Only letters and digits, so one double-click
 * selects the whole link in editors and chat apps.
 *
 * The bytes are one big-endian unsigned integer, written in base 62 with the most significant
 * digit first. A leading zero byte has no digit, so the first byte must not be 0 (the link format
 * puts its version byte first, and the version is never 0). For the same reason the text never
 * starts with the digit '0': the decoder refuses it, so each byte string has exactly one text.
 */

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// Eight base-62 digits fit in a double exactly (62^8 < 2^53). The conversions work on such
// chunks, so they need one BigInt operation per eight digits instead of one per digit.
const CHUNK_DIGITS = 8;
const CHUNK = 62n ** BigInt(CHUNK_DIGITS);

const VALUE = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) VALUE[ALPHABET.charCodeAt(i)] = i;

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/** 62^(8 * 2^k), computed once per k. */
const POWERS: bigint[] = [CHUNK];

/** Exactly 8 * 2^level digits of n (n < 62^(8 * 2^level)), with leading zero digits. */
function digitsOf(n: bigint, level: number): string {
    if (level === 0) {
        let value = Number(n);
        let out = '';
        for (let d = 0; d < CHUNK_DIGITS; d++) {
            out = ALPHABET[value % 62] + out;
            value = Math.floor(value / 62);
        }
        return out;
    }
    // Split at half the digits: two divisions per level instead of one per chunk.
    const half = POWERS[level - 1];
    return digitsOf(n / half, level - 1) + digitsOf(n % half, level - 1);
}

export function encodeBase62(bytes: Uint8Array): string {
    if (bytes.length === 0) return '';
    if (bytes[0] === 0) throw new Error('base62: leading zero byte');
    let hex = '';
    for (let i = 0; i < bytes.length; i++) hex += HEX[bytes[i]];
    const n = BigInt(`0x${hex}`);
    let level = 0;
    while (n >= POWERS[level]) {
        if (level + 1 >= POWERS.length) POWERS.push(POWERS[level] * POWERS[level]);
        level++;
    }
    const out = digitsOf(n, level);
    let start = 0;
    while (out[start] === '0') start++;
    return out.slice(start);
}

export function decodeBase62(text: string): Uint8Array {
    if (text.length === 0) return new Uint8Array(0);
    if (text[0] === '0') throw new Error('base62: leading zero digit');
    let n = 0n;
    const head = text.length % CHUNK_DIGITS || CHUNK_DIGITS;
    for (let start = 0, len = head; start < text.length; start += len, len = CHUNK_DIGITS) {
        let chunk = 0;
        for (let i = start; i < start + len; i++) {
            const code = text.charCodeAt(i);
            const v = code < 128 ? VALUE[code] : -1;
            if (v < 0) throw new Error(`base62: invalid character ${JSON.stringify(text[i])}`);
            chunk = chunk * 62 + v;
        }
        n = start === 0 ? BigInt(chunk) : n * CHUNK + BigInt(chunk);
    }
    let hex = n.toString(16);
    if (hex.length % 2) hex = `0${hex}`;
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
    return out;
}
