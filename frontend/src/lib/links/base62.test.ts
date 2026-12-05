import { describe, expect, it } from 'vitest';
import { decodeBase62, encodeBase62 } from './base62';

describe('base62', () => {
    it('round-trips bytes that do not start with zero', () => {
        for (const len of [1, 2, 7, 8, 9, 64, 300, 4465]) {
            const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff);
            bytes[0] = 1 + (len % 255);
            expect(decodeBase62(encodeBase62(bytes))).toEqual(bytes);
        }
    });

    it('keeps zero bytes after the first byte', () => {
        const bytes = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        expect(decodeBase62(encodeBase62(bytes))).toEqual(bytes);
    });

    it('writes known values', () => {
        expect(encodeBase62(Uint8Array.from([1]))).toBe('1');
        expect(encodeBase62(Uint8Array.from([61]))).toBe('z');
        expect(encodeBase62(Uint8Array.from([62]))).toBe('10');
        expect(encodeBase62(Uint8Array.from([1, 0]))).toBe('48'); // 256 = 4 * 62 + 8
        expect(decodeBase62('48')).toEqual(Uint8Array.from([1, 0]));
    });

    it('uses letters and digits only', () => {
        expect(encodeBase62(Uint8Array.from([1, 255, 0, 128, 7]))).toMatch(/^[0-9A-Za-z]+$/);
    });

    it('refuses a leading zero byte and a leading zero digit', () => {
        expect(() => encodeBase62(Uint8Array.from([0, 1]))).toThrow(/leading zero/);
        expect(() => decodeBase62('0z')).toThrow(/leading zero/);
        expect(() => decodeBase62('0')).toThrow(/leading zero/);
    });

    it('refuses other characters', () => {
        expect(() => decodeBase62('ab-c')).toThrow(/invalid character/);
        expect(() => decodeBase62('abcé')).toThrow(/invalid character/);
        expect(() => decodeBase62('ab c')).toThrow(/invalid character/);
    });

    it('converts the longest payload fast', () => {
        const bytes = Uint8Array.from({ length: 4465 }, (_, i) => (i * 7919 + 1) & 0xff);
        bytes[0] = 1;
        const start = performance.now();
        for (let i = 0; i < 10; i++) decodeBase62(encodeBase62(bytes));
        expect((performance.now() - start) / 10).toBeLessThan(20);
    });
});
