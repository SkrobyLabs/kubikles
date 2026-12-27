import { expect, it } from 'vitest';
import type { BottomTab } from '~/context/UIContext';
import { inspectorPins, startupPins, startupTabs } from './startup';

it('restores only available contexts once and keeps the active view current', () => {
    const input = [{ context: 'other', view: 'deployments' }, { context: 'removed', view: 'jobs' }, null,
        { context: 'other', view: 'pods' }, { context: 'current', view: 'pods' }];
    expect(startupTabs(input, ['other', 'current'], 'current', 'nodes')).toEqual([
        { context: 'other', view: 'deployments' }, { context: 'current', view: 'nodes' },
    ]);
});

it('restores resource coordinates as inert references without reviving an action, a draft or an arbitrary target', () => {
    const resourceMeta = { kind: 'Pod', name: 'worker', namespace: 'default', uid: 'expected-uid' };
    const tab: BottomTab = { id: 'shell-b', title: 'Shell', pinned: true, keepAlive: true, context: 'example',
        actionLabel: 'Shell', resourceMeta, content: 'never store the buffer' };
    const refs = inspectorPins([tab, tab, { ...tab, pinned: false }, { ...tab, context: 'gone' }], ['example']);
    expect(refs).toEqual([{ ...resourceMeta, context: 'example', view: 'pods' }]);
    const pins = startupPins([...refs, { ...refs[0], view: 'nodes' }, { ...refs[0], context: 'missing' }, 100, null], ['example']);
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatchObject({ needsReopen: true, resourceMeta, pinned: true, content: null, linkTarget: { action: 'details' } });
    expect(pins[0].keepAlive).toBeUndefined();
});
