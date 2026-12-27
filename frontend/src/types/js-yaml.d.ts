// Subset of the YAML reader and writer used by the resource inspectors.
declare module 'js-yaml' {
    export const JSON_SCHEMA: object;
    export function load(input: string, options?: { schema?: object }): any;
    export function loadAll(input: string, iterator: (document: any) => void, options?: { schema?: object }): void;
    export function dump(value: unknown, options?: Record<string, unknown>): string;
}
