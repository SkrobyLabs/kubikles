// Types for the part of the Node built-in zlib that the link tests use. Vitest runs in Node,
// but the frontend ships no Node typings.
declare module 'node:zlib' {
    export function deflateRawSync(data: Uint8Array, options?: { level?: number }): Uint8Array;
    export function inflateRawSync(data: Uint8Array): Uint8Array;
}
