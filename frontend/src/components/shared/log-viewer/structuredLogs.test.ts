import { describe, expect, it } from 'vitest';
import { parseLogLines } from './logUtils';
import { createLogReader, decodeLog, matchesLog, sampleLogs, SAMPLE_LINES } from './structuredLogs';

const line = (content: string) => ({ timestamp: '2026-12-27T14:20:18.374120500Z', content, source: 'initial' });
const read = createLogReader({ pod: 'api-0', container: 'api' });

describe('structured application logs', () => {
    it('qualifies identical pod names for cross-namespace snapshots without changing the single-namespace layout', () => {
        const entry = { ...line('ready'), namespace: 'ops', podName: 'api', container: 'server' };
        const multi = createLogReader({ allPods: true, qualifyPods: true });
        expect(multi(entry).fields.get('@pod')).toBe('ops/api');
        expect(multi({ ...entry, namespace: 'staging' }).fields.get('@pod')).toBe('staging/api');
        expect(read(entry).fields.get('@pod')).toBe('api');
    });

    it('decodes escaped output without changing the original or using application time as the transport cursor', () => {
        const payload = String.raw`{"schema":"shop.v1","timestamp":"2026-12-27T14:20:18.3741091Z","service":"worker","environment":"Production","level":"Information","message":"From \u002B00:00 to \u002B00:00\n\u0022done\u0022","source":"Shop.Jobs.UsageAggregationService"}`;
        const entry = Object.freeze(line(payload));
        const record = read(entry);
        expect(record.payload).toBe(payload);
        expect(Object.fromEntries(record.fields)).toMatchObject({
            '@time': entry.timestamp, '@appTime': '2026-12-27T14:20:18.3741091Z', '@pod': 'api-0', '@container': 'api',
            '@level': 'Information', '@message': 'From +00:00 to +00:00\n"done"', '@format': 'JSON',
            '@source': 'Shop.Jobs.UsageAggregationService', schema: 'shop.v1', environment: 'Production', service: 'worker',
        });
        expect(record.fields.has('message')).toBe(false);
        expect(record.aliases.get('@message')).toBe('message');
        expect(read(entry)).toBe(record);
        expect(matchesLog(entry, /\+00:00/gi, read)).toBe(true);
        expect(matchesLog(entry, /\\u002B/gi, read)).toBe(true);
        expect(matchesLog(entry, /374120500/g, read)).toBe(false);
    });

    it('handles aliases, leaves extra aliases available and keeps literal keys distinct from paths and metadata', () => {
        const record = read(line('{"@m":"hello","@l":"Warn","@timestamp":"earlier","request":{"status":"001","ok":false,"items":[1,2]},"request.status":0,"@time":null,"__proto__":"safe","x":"","logger":"Orders.Handler","logger_name":"extra"}'));
        expect(Object.fromEntries(record.fields)).toMatchObject({
            '@message': 'hello', '@level': 'Warn', '@appTime': 'earlier', '@source': 'Orders.Handler',
            'request.status': '001', 'request.ok': 'false', 'request.items': '[1,2]', '["request.status"]': '0',
            '["@time"]': 'null', x: '', logger_name: 'extra',
        });
        expect(record.fields.get('__proto__')).toBe('safe');
        expect(matchesLog(line('{"request":{"status":503}}'), /request\.status/g, read)).toBe(true);
    });

    it('preserves large numeric IDs, even on webviews without access to number tokens', () => {
        const raw = '{"id":9223372036854775807,"msg":"created"}';
        const { fields } = read(line(raw));
        if (fields.get('@format') === 'Text') expect(fields.get('@message')).toBe(raw);
        else expect(fields.get('id')).toBe('9223372036854775807');
    });

    it('understands complete logfmt records with escaped quotes and empty values', () => {
        const entry = line(String.raw`level=warn msg="a \"slow\" connection" duration=001 url=/foo?x=4 other=`);
        expect(Object.fromEntries(read(entry).fields)).toMatchObject({
            '@format': 'logfmt', '@message': 'a "slow" connection', '@level': 'warn', url: '/foo?x=4', duration: '001', other: '',
        });
    });

    it.each(['[warn] hello', 'some text id=4', 'id=one', 'k=v k=v', 'a=b c="unclosed', 'a=b c=d text',
        'a=b c="unescaped\\q"', '["a","b"]', '{"msg":"here"', '  at file:25', 'panic: fatal error'])('keeps %j as text', content => {
        const result = read(line(content));
        expect(result.fields.get('@format')).toBe('Text');
        expect(result.fields.get('@message')).toBe(content);
        expect(result.payload).toBe(content);
    });

    it('keeps objects without a message readable and keeps the original ANSI payload', () => {
        const text = '{"count":0,"message":null}';
        expect(read(line(text)).fields.get('@message')).toBe(text);
        const entry = line('\x1b[31m{"level":"error","msg":"oops"}\x1b[0m');
        expect(read(entry).fields.get('@message')).toBe('oops');
        expect(read(entry).payload).toBe(entry.content);
    });

    it('bounds discovery and retains original lines beyond the parsing and field limits', () => {
        const large = line(JSON.stringify({ message: 'x'.repeat(150000) }));
        expect(read(large).limited).toBe(true);
        expect(read(large).fields.get('@message')).toBe(large.content);
        const noisy = line(JSON.stringify({ ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['label' + i, i])), message: 'last' }));
        expect(read(noisy).limited).toBe(true);
        expect(read(noisy).fields.size).toBeLessThan(150);
        expect(read(noisy).fields.get('@message')).toBe('last');
    });
});

describe('Kubernetes envelopes', () => {
    it('preserves indentation even when the timestamp has no fractional part', () => {
        const entries = parseLogLines('2026-12-27T14:20:00Z   at main\n2026-12-27T14:20:00.123Z  {"msg":"start"}', 'initial');
        expect(entries[0].content).toBe('  at main');
        expect(read(entries[1]).payload).toBe(' {"msg":"start"}');
    });

    it.each([
        ['[api-0/main]', { allPods: true, allContainers: true }],
        ['[api-0]', { allPods: true, container: 'main' }],
        ['[main]', { allContainers: true, pod: 'api-0' }],
        ['[api-0]', { allPods: true, allContainers: true, podContainerMap: { 'api-0': ['main'] } }],
    ] as const)('extracts %s only for merged records', (prefix, scope) => {
        const entry = line(prefix + '  {"message":"hi"}');
        expect(read(entry).fields.get('@message')).toBe(entry.content);
        const decoded = decodeLog(entry, { ...scope });
        expect(decoded.payload).toBe(' {"message":"hi"}');
        expect(Object.fromEntries(decoded.fields)).toMatchObject({ '@pod': 'api-0', '@container': 'main', '@message': 'hi' });
    });

    it('keeps bracket tags in snapshot payloads with explicit source metadata', () => {
        const entry = { ...line('[debug] app'), podName: 'one', container: 'two' };
        const record = decodeLog(entry, { allPods: true, allContainers: true });
        expect(record.payload).toBe(entry.content);
        expect(record.fields.get('@pod')).toBe('one');
    });
});

describe('discovery', () => {
    it('samples the published tail, and keeps arrays and deep objects in Details', () => {
        const entries = [
            line('startup'),
            line('{"msg":"ready","chain":{"a":{"b":{"c":{"d":{"e":{"f":{"g":"stop"}}}}}}},"tags":["a","b"]}'),
            line('unpublished'),
        ];
        const sample = sampleLogs(entries, 2, read, 1);
        expect(sample.size).toBe(1);
        expect(sample.structured).toBe(1);
        expect([...sample.counts.keys()].some(k => k === 'tags' || k.startsWith('chain'))).toBe(false);
        expect(read(entries[1]).fields.get('tags')).toBe('["a","b"]');
        expect(read(entries[1]).fields.get('chain.a.b.c.d.e.f')).toBe('{"g":"stop"}');
    });

    it('counts sparse fields and disambiguates logger suffixes', () => {
        const rows = ['A.Orders.Handler', 'A.Stock.Handler', 'A.CartService'].map(source => line(JSON.stringify({ source, msg: 'x' })));
        const sample = sampleLogs([...rows, line('banner')], 4, read);
        expect(sample.size).toBe(4);
        expect(sample.structured).toBe(3);
        expect(sample.counts.get('@source')).toBe(3);
        expect(sample.sources.get('A.Stock.Handler')).toBe('…Stock.Handler');
        expect(sample.sources.get('A.CartService')).toBe('…CartService');
    });

    it('reads only the published tail and caps arbitrary keys from dynamic objects', () => {
        const entries = Array.from({ length: 5000 }, (_, i) => line(JSON.stringify({ ['user' + i]: i, ['id' + i]: i })));
        let calls = 0;
        const sample = sampleLogs(entries, 4900, e => { calls++; return read(e); });
        expect(calls).toBe(SAMPLE_LINES);
        expect(sample.counts.get('user4899')).toBe(1);
        expect(sample.counts.has('user4900')).toBe(false);
        expect(sample.counts.size).toBeLessThan(270);
        expect(sample.limited).toBe(true);
    });
});
