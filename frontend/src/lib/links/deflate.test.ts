import { describe, expect, it } from 'vitest';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { crc32 } from './crc32';
import { DEFLATE_MAX_INPUT, INFLATE_MAX_OUTPUT, deflateRaw, inflateRaw } from './deflate';

const latin1 = (s: string): Uint8Array => Uint8Array.from(s, c => c.charCodeAt(0));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Writes DEFLATE bit fields: values least significant bit first, Huffman codes most significant bit first. */
class Bits {
    private bits: number[] = [];
    value(v: number, n: number): this {
        for (let i = 0; i < n; i++) this.bits.push((v >>> i) & 1);
        return this;
    }
    code(c: number, n: number): this {
        for (let i = n - 1; i >= 0; i--) this.bits.push((c >>> i) & 1);
        return this;
    }
    bytes(): Uint8Array {
        const out = new Uint8Array(Math.ceil(this.bits.length / 8));
        this.bits.forEach((b, i) => { out[i >> 3] |= b << (i & 7); });
        return out;
    }
}

/**
 * A dynamic block whose literal/length code has one code (end of block) of the given length.
 * Code length code: 18 -> '0', 0 -> '10', len -> '11'.
 */
function singleCodeBlock(len: 1 | 2): Uint8Array {
    const ncode = len === 1 ? 18 : 16; // HCLEN order puts symbol 1 at index 17 and symbol 2 at index 15
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    const b = new Bits().value(1, 1).value(2, 2).value(0, 5).value(0, 5).value(ncode - 4, 4);
    for (let i = 0; i < ncode; i++) {
        const sym = order[i];
        b.value(sym === 18 ? 1 : sym === 0 || sym === len ? 2 : 0, 3);
    }
    b.code(0b0, 1).value(127, 7); // 138 zeros
    b.code(0b0, 1).value(107, 7); // 118 zeros: symbols 0-255 have no code
    b.code(0b11, 2); // symbol 256 has length len
    b.code(0b10, 2); // the one distance code has length 0
    b.code(0, len); // end of block
    return b.bytes();
}

describe('crc32', () => {
    it('matches the zlib reference value', () => {
        expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
        expect(crc32(new Uint8Array(0))).toBe(0);
    });
});

describe('deflate', () => {
    const samples = [
        '',
        'a',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'shop/checkout-api-7d9f8b6c5-x2kqp shop checkout-api',
        'x'.repeat(1000) + 'y'.repeat(300) + 'xyz'.repeat(200),
        Array.from({ length: 2000 }, (_, i) => String.fromCharCode((i * 7919) % 256)).join(''),
    ];

    it('writes data that zlib reads back', () => {
        for (const s of samples) {
            const input = latin1(s);
            expect(same(new Uint8Array(inflateRawSync(deflateRaw(input))), input)).toBe(true);
        }
    });

    it('reads stored, fixed and dynamic blocks that zlib writes', () => {
        for (const s of samples) {
            const input = latin1(s);
            for (const level of [0, 1, 6, 9]) {
                const packed = new Uint8Array(deflateRawSync(input, { level }));
                expect(same(inflateRaw(packed), input)).toBe(true);
            }
        }
    });

    it('rejects damaged input instead of returning garbage', () => {
        expect(() => inflateRaw(Uint8Array.from([0xff, 0xff, 0xff]))).toThrow();
        expect(() => inflateRaw(Uint8Array.from([]))).toThrow();
        const packed = deflateRaw(latin1('shop/checkout-api shop/checkout-api'));
        expect(() => inflateRaw(packed.subarray(0, packed.length - 1))).toThrow();
    });

    it('rejects bytes after the final block', () => {
        const packed = deflateRaw(latin1('checkout-api'));
        const extra = Uint8Array.from([...packed, 0]);
        expect(() => inflateRaw(extra)).toThrow(/after the final block/);
    });

    it('allows an incomplete code only for one code of length 1, as puff.c does', () => {
        const one = singleCodeBlock(1);
        const two = singleCodeBlock(2);
        expect(inflateRaw(one)).toEqual(new Uint8Array(0));
        expect(new Uint8Array(inflateRawSync(one))).toEqual(new Uint8Array(0));
        expect(() => inflateRaw(two)).toThrow(/incomplete literal\/length code/);
        expect(() => inflateRawSync(two)).toThrow();
    });

    it('refuses input above its limit', () => {
        expect(() => deflateRaw(new Uint8Array(DEFLATE_MAX_INPUT + 1))).toThrow(/too large/);
        expect(deflateRaw(new Uint8Array(DEFLATE_MAX_INPUT)).length).toBeGreaterThan(0);
    });

    it('stops an inflate bomb at the output limit', () => {
        const bomb = new Uint8Array(deflateRawSync(new Uint8Array(1024 * 1024), { level: 9 }));
        expect(bomb.length).toBeLessThan(2048);
        expect(() => inflateRaw(bomb)).toThrow(/output too large/);
        expect(() => inflateRaw(bomb, 8192)).toThrow(/output too large/);
        const fits = new Uint8Array(deflateRawSync(new Uint8Array(8192), { level: 9 }));
        expect(inflateRaw(fits, 8192).length).toBe(8192);
        expect(() => inflateRaw(fits, 8191)).toThrow(/output too large/);
        expect(INFLATE_MAX_OUTPUT).toBe(64 * 1024);
    });

    it('compresses a body of the longest link fast', () => {
        const input = Uint8Array.from({ length: 7000 }, (_, i) => (i * 31) & 0xff);
        const start = performance.now();
        for (let i = 0; i < 20; i++) deflateRaw(input);
        expect((performance.now() - start) / 20).toBeLessThan(10);
    });
});
