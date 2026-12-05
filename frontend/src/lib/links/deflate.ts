/*
 * The decoder in this file (inflateRaw and its helpers) is an altered version of puff.c from the
 * zlib distribution: a TypeScript port with an output limit and a check for trailing bytes. The
 * encoder (deflateRaw) is not part of puff.c. The notice of puff.c follows.
 *
 *   puff.c
 *   Copyright (C) 2002-2013 Mark Adler, all rights reserved
 *   version 2.3, 21 Jan 2013
 *
 *   This software is provided 'as-is', without any express or implied
 *   warranty.  In no event will the author be held liable for any damages
 *   arising from the use of this software.
 *
 *   Permission is granted to anyone to use this software for any purpose,
 *   including commercial applications, and to alter it and redistribute it
 *   freely, subject to the following restrictions:
 *
 *   1. The origin of this software must not be misrepresented; you must not
 *      claim that you wrote the original software. If you use this software
 *      in a product, an acknowledgment in the product documentation would be
 *      appreciated but is not required.
 *   2. Altered source versions must be plainly marked as such, and must not be
 *      misrepresented as being the original software.
 *   3. This notice may not be removed or altered from any source distribution.
 *
 *   Mark Adler    madler@alumni.caltech.edu
 */

/**
 * Raw DEFLATE (RFC 1951) for the link payload. It is synchronous and uses no platform API, so
 * the same input gives the same link on every platform.
 *
 * deflateRaw writes one final block with the fixed Huffman codes and greedy LZ77 matches found
 * through hash chains. For inputs of a few hundred bytes the fixed codes are about as small as
 * dynamic codes, because no code table is sent. inflateRaw reads stored, fixed and dynamic blocks.
 */

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

/** deflateRaw refuses larger inputs. */
export const DEFLATE_MAX_INPUT = 16 * 1024;
/** inflateRaw stops at this output size unless the caller gives a smaller limit. */
export const INFLATE_MAX_OUTPUT = 64 * 1024;

const WINDOW = 32768;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const HASH_BITS = 13;
const HASH_SIZE = 1 << HASH_BITS;
const MAX_CHAIN = 128;

// ---------------------------------------------------------------------------------------------
// Compression
// ---------------------------------------------------------------------------------------------

class BitWriter {
    private out: number[] = [];
    private buf = 0;
    private cnt = 0;

    /** n bits of value, least significant bit first (header fields and extra bits). */
    bits(value: number, n: number): void {
        for (let i = 0; i < n; i++) {
            this.buf |= ((value >>> i) & 1) << this.cnt;
            if (++this.cnt === 8) {
                this.out.push(this.buf);
                this.buf = 0;
                this.cnt = 0;
            }
        }
    }

    /** A Huffman code, most significant bit first. */
    code(code: number, len: number): void {
        for (let i = len - 1; i >= 0; i--) this.bits((code >>> i) & 1, 1);
    }

    /** The bytes. The unused bits of the last byte are 0. */
    finish(): Uint8Array {
        if (this.cnt > 0) this.out.push(this.buf);
        return Uint8Array.from(this.out);
    }
}

function writeLitLen(w: BitWriter, sym: number): void {
    if (sym < 144) w.code(0x30 + sym, 8);
    else if (sym < 256) w.code(0x190 + sym - 144, 9);
    else if (sym < 280) w.code(sym - 256, 7);
    else w.code(0xc0 + sym - 280, 8);
}

function baseIndex(table: number[], value: number): number {
    let i = table.length - 1;
    while (table[i] > value) i--;
    return i;
}

export function deflateRaw(input: Uint8Array): Uint8Array {
    if (input.length > DEFLATE_MAX_INPUT) throw new Error('deflate: input too large');
    const w = new BitWriter();
    w.bits(1, 1); // BFINAL
    w.bits(1, 2); // BTYPE 01: fixed Huffman codes
    const head = new Int32Array(HASH_SIZE).fill(-1);
    const prev = new Int32Array(input.length).fill(-1);
    const hashAt = (p: number) => ((input[p] << 10) ^ (input[p + 1] << 5) ^ input[p + 2]) & (HASH_SIZE - 1);
    const insert = (p: number) => {
        if (p + MIN_MATCH > input.length) return;
        const h = hashAt(p);
        prev[p] = head[h];
        head[h] = p;
    };
    let pos = 0;
    while (pos < input.length) {
        let bestLen = 0;
        let bestDist = 0;
        const maxLen = Math.min(MAX_MATCH, input.length - pos);
        if (maxLen >= MIN_MATCH) {
            // The chain holds earlier positions with the same hash, nearest first. The first
            // longest match wins, so a tie goes to the shortest distance.
            let chain = MAX_CHAIN;
            for (let cand = head[hashAt(pos)]; cand >= 0 && pos - cand <= WINDOW && chain-- > 0; cand = prev[cand]) {
                let len = 0;
                while (len < maxLen && input[cand + len] === input[pos + len]) len++;
                if (len > bestLen) {
                    bestLen = len;
                    bestDist = pos - cand;
                    if (len === maxLen) break;
                }
            }
        }
        if (bestLen >= MIN_MATCH) {
            const li = baseIndex(LBASE, bestLen);
            writeLitLen(w, 257 + li);
            w.bits(bestLen - LBASE[li], LEXT[li]);
            const di = baseIndex(DBASE, bestDist);
            w.code(di, 5);
            w.bits(bestDist - DBASE[di], DEXT[di]);
            for (let i = 0; i < bestLen; i++) insert(pos + i);
            pos += bestLen;
        } else {
            writeLitLen(w, input[pos]);
            insert(pos);
            pos++;
        }
    }
    writeLitLen(w, 256);
    return w.finish();
}

// ---------------------------------------------------------------------------------------------
// Decompression (port of puff.c)
// ---------------------------------------------------------------------------------------------

class BitReader {
    pos = 0;
    private buf = 0;
    private cnt = 0;

    constructor(private readonly data: Uint8Array) {}

    bits(n: number): number {
        let val = this.buf;
        while (this.cnt < n) {
            if (this.pos >= this.data.length) throw new Error('inflate: unexpected end of data');
            val |= this.data[this.pos++] << this.cnt;
            this.cnt += 8;
        }
        this.buf = val >>> n;
        this.cnt -= n;
        return val & ((1 << n) - 1);
    }

    /** Drops the bits left in the current byte (stored blocks start on a byte boundary). */
    alignToByte(): void {
        this.buf = 0;
        this.cnt = 0;
    }

    byte(): number {
        if (this.pos >= this.data.length) throw new Error('inflate: unexpected end of data');
        return this.data[this.pos++];
    }

    /** True when every input byte was read. */
    get atEnd(): boolean {
        return this.pos === this.data.length;
    }
}

interface Huffman {
    count: Int16Array;
    symbol: Int16Array;
}

/** Canonical Huffman table from code lengths; returns the unused code space (0 when complete). */
function construct(h: Huffman, lengths: ArrayLike<number>, n: number): number {
    h.count.fill(0);
    for (let s = 0; s < n; s++) h.count[lengths[s]]++;
    if (h.count[0] === n) return 0;
    let left = 1;
    for (let len = 1; len <= 15; len++) {
        left <<= 1;
        left -= h.count[len];
        if (left < 0) throw new Error('inflate: over-subscribed code');
    }
    const offs = new Int16Array(16);
    for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + h.count[len];
    for (let s = 0; s < n; s++) if (lengths[s] !== 0) h.symbol[offs[lengths[s]]++] = s;
    return left;
}

function decode(r: BitReader, h: Huffman): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= 15; len++) {
        code |= r.bits(1);
        const count = h.count[len];
        if (code - count < first) return h.symbol[index + (code - first)];
        index += count;
        first += count;
        first <<= 1;
        code <<= 1;
    }
    throw new Error('inflate: invalid code');
}

class Output {
    readonly bytes: number[] = [];
    constructor(private readonly max: number) {}

    push(b: number): void {
        if (this.bytes.length >= this.max) throw new Error('inflate: output too large');
        this.bytes.push(b);
    }
}

function codes(r: BitReader, out: Output, lencode: Huffman, distcode: Huffman): void {
    const o = out.bytes;
    for (;;) {
        let sym = decode(r, lencode);
        if (sym < 256) {
            out.push(sym);
            continue;
        }
        if (sym === 256) return;
        sym -= 257;
        if (sym >= 29) throw new Error('inflate: invalid length symbol');
        const len = LBASE[sym] + r.bits(LEXT[sym]);
        const dsym = decode(r, distcode);
        if (dsym >= 30) throw new Error('inflate: invalid distance symbol');
        const dist = DBASE[dsym] + r.bits(DEXT[dsym]);
        if (dist > o.length) throw new Error('inflate: distance too far back');
        for (let i = 0; i < len; i++) out.push(o[o.length - dist]);
    }
}

function newHuffman(n: number): Huffman {
    return { count: new Int16Array(16), symbol: new Int16Array(n) };
}

let fixedTables: { len: Huffman; dist: Huffman } | null = null;

function fixed(): { len: Huffman; dist: Huffman } {
    if (fixedTables) return fixedTables;
    const lengths: number[] = [];
    for (let s = 0; s < 144; s++) lengths[s] = 8;
    for (let s = 144; s < 256; s++) lengths[s] = 9;
    for (let s = 256; s < 280; s++) lengths[s] = 7;
    for (let s = 280; s < 288; s++) lengths[s] = 8;
    const len = newHuffman(288);
    construct(len, lengths, 288);
    const dist = newHuffman(30);
    construct(dist, new Array(30).fill(5), 30);
    fixedTables = { len, dist };
    return fixedTables;
}

const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function dynamic(r: BitReader, out: Output): void {
    const nlen = r.bits(5) + 257;
    const ndist = r.bits(5) + 1;
    const ncode = r.bits(4) + 4;
    if (nlen > 286 || ndist > 30) throw new Error('inflate: bad counts');
    const lengths = new Array(320).fill(0);
    for (let i = 0; i < ncode; i++) lengths[ORDER[i]] = r.bits(3);
    const lencode = newHuffman(286);
    // The code length code must be complete.
    if (construct(lencode, lengths, 19) !== 0) throw new Error('inflate: incomplete code length code');
    let index = 0;
    while (index < nlen + ndist) {
        let sym = decode(r, lencode);
        if (sym < 16) {
            lengths[index++] = sym;
            continue;
        }
        let len = 0;
        if (sym === 16) {
            if (index === 0) throw new Error('inflate: repeat with no previous length');
            len = lengths[index - 1];
            sym = 3 + r.bits(2);
        } else if (sym === 17) {
            sym = 3 + r.bits(3);
        } else {
            sym = 11 + r.bits(7);
        }
        if (index + sym > nlen + ndist) throw new Error('inflate: too many lengths');
        while (sym--) lengths[index++] = len;
    }
    if (lengths[256] === 0) throw new Error('inflate: no end-of-block code');
    // An incomplete code is allowed only for a single code of length 1 (puff.c: n == count[0] + count[1]).
    if (construct(lencode, lengths, nlen) && nlen !== lencode.count[0] + lencode.count[1]) {
        throw new Error('inflate: incomplete literal/length code');
    }
    const distcode = newHuffman(30);
    const distLengths = lengths.slice(nlen, nlen + ndist);
    if (construct(distcode, distLengths, ndist) && ndist !== distcode.count[0] + distcode.count[1]) {
        throw new Error('inflate: incomplete distance code');
    }
    codes(r, out, lencode, distcode);
}

function stored(r: BitReader, out: Output): void {
    r.alignToByte();
    const len = r.byte() | (r.byte() << 8);
    const nlen = r.byte() | (r.byte() << 8);
    if (len !== (~nlen & 0xffff)) throw new Error('inflate: stored block length mismatch');
    for (let i = 0; i < len; i++) out.push(r.byte());
}

/**
 * Decompresses raw DEFLATE data. It throws on damaged data, on output larger than maxOutput,
 * and on bytes after the final block.
 */
export function inflateRaw(input: Uint8Array, maxOutput: number = INFLATE_MAX_OUTPUT): Uint8Array {
    const r = new BitReader(input);
    const out = new Output(Math.min(maxOutput, INFLATE_MAX_OUTPUT));
    let last = 0;
    do {
        last = r.bits(1);
        const type = r.bits(2);
        if (type === 0) stored(r, out);
        else if (type === 1) codes(r, out, fixed().len, fixed().dist);
        else if (type === 2) dynamic(r, out);
        else throw new Error('inflate: invalid block type');
    } while (!last);
    if (!r.atEnd) throw new Error('inflate: bytes after the final block');
    return Uint8Array.from(out.bytes);
}
