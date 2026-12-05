import { describe, expect, it } from 'vitest';
import { clearPendingIntent, getOpener, intentKey, markListMounted, mountedList, peekPendingIntent, registerOpener, setPendingIntent, subscribeLinkIntent, takePendingIntent } from './openers';

describe('opener registry', () => {
    it('keys openers by view and action, so kinds with one name do not collide', () => {
        const core = () => {};
        const knative = () => {};
        const offCore = registerOpener('services', 'edit', core);
        const offKnative = registerOpener('cr:serving.knative.dev:v1:services:Service:true', 'edit', knative);
        expect(getOpener('services', 'edit')).toBe(core);
        expect(getOpener('cr:serving.knative.dev:v1:services:Service:true', 'edit')).toBe(knative);
        offCore();
        offKnative();
        expect(getOpener('services', 'edit')).toBeUndefined();
    });

    it('serves the latest registration and restores the earlier one when it leaves', () => {
        const list = () => {};
        const panel = () => {};
        const offList = registerOpener('pods', 'logs', list);
        const offPanel = registerOpener('pods', 'logs', panel);
        expect(getOpener('pods', 'logs')).toBe(panel);
        offPanel();
        expect(getOpener('pods', 'logs')).toBe(list);
        offPanel();
        expect(getOpener('pods', 'logs')).toBe(list);
        offList();
        expect(getOpener('pods', 'logs')).toBeUndefined();
    });

    it('removes only its own registration when two register the same function', () => {
        const fn = () => {};
        const a = registerOpener('nodes', 'shell', fn);
        const b = registerOpener('nodes', 'shell', fn);
        a();
        expect(getOpener('nodes', 'shell')).toBe(fn);
        b();
        expect(getOpener('nodes', 'shell')).toBeUndefined();
    });
});

describe('mounted main list', () => {
    it('reports the latest list and falls back when it unmounts', () => {
        const offA = markListMounted({ view: 'pods', context: 'a' });
        const offB = markListMounted({ view: 'deployments', context: 'a' });
        expect(mountedList()).toEqual({ view: 'deployments', context: 'a' });
        offB();
        expect(mountedList()).toEqual({ view: 'pods', context: 'a' });
        offA();
        expect(mountedList()).toBeNull();
    });
});

describe('pending link intents', () => {
    it('keys by context, so the same pod name in another cluster does not take it', () => {
        setPendingIntent(intentKey('prod', 'shell', 'web', 'api-0'), { container: 'app', confirm: true }, 1000);
        expect(peekPendingIntent(intentKey('dev', 'shell', 'web', 'api-0'), 1000)).toBeUndefined();
        expect(peekPendingIntent(intentKey('prod', 'shell', 'web', 'api-0'), 1000)).toEqual({ container: 'app', confirm: true });
    });

    it('reads twice (StrictMode renders) until cleared', () => {
        const k = intentKey('c', 'logs', 'ns', 'p');
        setPendingIntent(k, { container: 'side' }, 0);
        expect(peekPendingIntent(k, 1)).toEqual({ container: 'side' });
        expect(peekPendingIntent(k, 2)).toEqual({ container: 'side' });
        clearPendingIntent(k);
        expect(peekPendingIntent(k, 3)).toBeUndefined();
    });

    it('gives the intent to an open tab of the object and keeps nothing pending', () => {
        const k = intentKey('c', 'shell', 'ns', 'p');
        const got: unknown[] = [];
        const stop = subscribeLinkIntent(k, i => got.push(i));
        setPendingIntent(intentKey('c', 'shell', 'ns', 'other'), { confirm: true }, 0);
        setPendingIntent(k, { container: 'app', confirm: true }, 0);
        expect(got).toEqual([{ container: 'app', confirm: true }]);
        expect(peekPendingIntent(k, 1)).toBeUndefined();
        stop();
        setPendingIntent(k, { confirm: true }, 0);
        expect(got).toHaveLength(1);
        expect(peekPendingIntent(k, 1)).toEqual({ confirm: true });
        clearPendingIntent(k);
    });

    it('hands the intent to the opener once, so a tab that mounts late still waits for a click', () => {
        const k = intentKey('prod', 'shell', 'web', 'api-1');
        setPendingIntent(k, { container: 'app', confirm: true }, 0);
        // The opener takes it when it opens the tab; the tab can mount after the expiry.
        expect(takePendingIntent(k, 5)).toEqual({ container: 'app', confirm: true });
        expect(takePendingIntent(k, 6)).toBeUndefined();
        expect(peekPendingIntent(k, 6)).toBeUndefined();
        // An expired intent is not handed out.
        setPendingIntent(k, { confirm: true }, 0);
        expect(takePendingIntent(k, 10_001)).toBeUndefined();
    });

    it('expires', () => {
        const k = intentKey('c', 'files', 'ns', 'p');
        setPendingIntent(k, { confirm: true }, 0);
        expect(peekPendingIntent(k, 10_001)).toBeUndefined();
    });
});
