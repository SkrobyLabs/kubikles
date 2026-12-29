import { expect, test, type Page } from '@playwright/test';
import { launch } from './bridge';

const meta = (name: string, namespace = 'default') => ({ name, namespace, uid: name + '-uid', resourceVersion: '12', creationTimestamp: '2026-05-01T00:00:00Z' });
const clickRow = async (page: Page, name: string) => {
    await page.locator('.inspection-list tbody tr').filter({ hasText: name }).first().click();
};


const terminal = {
    StartTerminalSession: { __responses: ['session-1', 'session-2'] },
    CheckShellTarget: { __responses: ['Running'] },
    SendTerminalInput: { __responses: [null] },
    CloseTerminalSession: { __responses: [null] },
};
async function openShell(page: Page, name: string) {
    await page.getByRole('button', { name: 'Actions for ' + name }).first().click();
    await page.getByRole('button', { name: 'Shell', exact: true }).first().click();
}
test('pod shell reviews the exact UID, suspends input on interruption and refuses a replacement', async ({ page }) => {
    await launch(page, 'pods', 'desktop', { ...terminal, CheckShellTarget: { __responses: ['Running', { __fail: 'Pod replaced' }] } });
    await openShell(page, 'example-pod');
    const review = page.getByTestId('kubikles-link-confirm');
    await expect(review).toContainText('default/example-pod');
    await expect(review).toContainText('app');
    await expect(review).toContainText('example-pod');
    await review.getByRole('button', { name: 'Connect' }).click();
    await expect(page.locator('.session-target [role=status]')).toHaveText('Connected');
    await page.keyboard.type('k');
    await expect.poll(() => page.evaluate(() => (window as any).fixtureCalls.SendTerminalInput?.length)).toBe(1);
    await page.evaluate(() => (window as any).emitFixture('terminal:output', { sessionId: 'session-1', error: 'stream interrupted' }));
    await expect(page.getByText('Stream interrupted', { exact: true })).toBeVisible();
    await page.keyboard.type('k');
    await page.getByRole('button', { name: 'Verify and resume' }).click();
    await expect(page.locator('.inspection-message[role=alert]')).toContainText('Pod replaced');
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(review).toBeVisible();
    const calls = await page.evaluate(() => (window as any).fixtureCalls);
    expect(calls.StartTerminalSession).toHaveLength(1);
    expect(calls.StartTerminalSession[0][0]).toMatchObject({ context: 'example', namespace: 'default', podUID: 'example-pod', container: 'app' });
    expect(calls.SendTerminalInput).toEqual([['session-1','k']]);
    expect(calls.CloseTerminalSession).toEqual([['session-1']]);
});

test('node shell explicitly reviews a custom host image and retries cleanup by the original helper UID', async ({ page }) => {
    const node = { metadata: meta('worker', ''), spec: {}, status: { conditions: [{ type: 'Ready', status: 'True' }] } };
    const helper = { namespace: 'default', podName: 'node-shell-worker-01', uid: 'helper-1' };
    await launch(page, 'nodes', 'desktop', { ...terminal, ListNodes: [node],
        CreateNodeDebugPod: { __responses: [helper] },
        CleanupNodeDebugPod: { __responses: [{ __fail: 'temporary outage' }, null] },
    });
    await openShell(page, 'worker');
    const panel = page.locator('.host-session');
    await panel.getByLabel('Image or custom reference').fill('example.invalid/tools:1');
    await panel.getByText('Review host access').click();
    await expect(panel).toContainText('Commands run on the host');
    await expect(panel).toContainText('worker-uid');
    await panel.getByText('Create helper and connect').click();
    await expect(panel.locator('.session-target [role=status]')).toHaveText('Connected');
    await page.evaluate(() => (window as any).emitFixture('terminal:output', { sessionId: 'session-1', done: true }));
    await expect(panel).toContainText('Cleanup incomplete');
    await expect(panel).toContainText(helper.podName);
    await panel.getByRole('button', { name: 'Retry cleanup' }).click();
    await expect(panel).toContainText('Helper deletion accepted');
    const calls = await page.evaluate(() => (window as any).fixtureCalls);
    expect(calls.CreateNodeDebugPod).toEqual([['example','worker','worker-uid','example.invalid/tools:1']]);
    expect(calls.CleanupNodeDebugPod).toEqual(Array(2).fill(['example',helper.podName,helper.uid]));
});

test('pod files preview text, show read-only mounts and require overwrite approval', async ({ page }) => {
    const storage = { containers: [{ name: 'main', volumeMounts: [
        { name: 'work', mountPath: '/work' }, { name: 'config', mountPath: '/work/config' },
    ] }], volumes: [{ name: 'work', emptyDir: {} }, { name: 'config', configMap: { name: 'settings' } }] };
    await launch(page, 'pods', 'desktop', { ListPods: [{ metadata: meta('store'), spec: storage, status: { phase: 'Running' } }],
        ChoosePodUpload: '/local/info.txt', UploadFileToPod: { __responses: [null] },
        PreviewPodText: { __responses: ['mode=prod\ntoken=never-preview'] },
    });
    await page.getByRole('button', { name: 'Actions for store' }).click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Files in default/store' });
    expect(await page.evaluate(() => (window as any).podFiles.lists)).toEqual([]);
    await panel.getByRole('button', { name: 'Connect', exact: true }).click();
    await panel.getByLabel('Jump to mount').selectOption('/work/config');
    await expect(panel.getByRole('button', { name: 'Upload file' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'New folder' })).toHaveCount(0);
    await panel.getByText('info.txt', { exact: true }).click();
    await panel.getByText(/Preview text/).click();
    await expect(panel.locator('pre')).toContainText('mode=prod');
    await expect(panel.locator('pre')).not.toContainText('never-preview');
    await panel.getByLabel('Jump to mount').selectOption('/work');
    await panel.getByRole('button', { name: 'Upload file' }).click();
    const review = page.getByRole('dialog', { name: 'Review transfer' });
    await expect(review).toContainText('/work/info.txt');
    await expect(review.getByRole('button', { name: 'Upload 0' })).toBeDisabled();
    await review.getByLabel(/Replace existing/).check();
    await review.getByRole('button', { name: 'Upload 1' }).click();
    await panel.getByRole('button', { name: 'Transfers (1)' }).click();
    await expect(panel.locator('.file-history')).toContainText('/work/info.txt · Complete');
    const calls = await page.evaluate(() => (window as any).fixtureCalls);
    expect(calls.UploadFileToPod).toEqual([[{ uid: 'store-uid', pod: 'store', namespace: 'default', context: 'example', container: 'main', mode: 'direct' },
        '/local/info.txt', '/work/', true]]);
});

test('closing a node shell while the helper is starting still cleans up only the returned UID', async ({ page }) => {
    const node = { metadata: meta('worker', ''), spec: {}, status: { conditions: [{ type: 'Ready', status: 'True' }] } };
    const target = { namespace: 'default', podName: 'helper-created-late', uid: 'helper-late-uid' };
    await launch(page, 'nodes', 'desktop', { ...terminal, ListNodes: [node],
        CleanupNodeDebugPod: { __responses: [{ __fail: 'temporary outage' }, null] },
    });
    await openShell(page, 'worker');
    const panel = page.locator('.host-session');
    await page.evaluate(() => {
        const host = window as any;
        host.kubikles.app.CreateNodeDebugPod = () => new Promise(resolve => { host.createdHelper = resolve; });
    });
    await panel.getByText('Review host access').click();
    await panel.getByText('Create helper and connect').click();
    await expect(panel).toContainText('Creating helper');
    await page.getByRole('tablist', { name: 'Inspector tabs' }).getByRole('tab', { selected: true }).press('Delete');
    await expect(panel).toHaveCount(0);
    await page.evaluate(helper => (window as any).createdHelper(helper), target);
    await expect(page.getByText('Node helper cleanup failed').first()).toBeVisible();
    await page.getByRole('button', { name: 'Retry cleanup' }).first().click();
    await expect.poll(() => page.evaluate(() => (window as any).fixtureCalls.CleanupNodeDebugPod))
        .toEqual(Array(2).fill(['example', target.podName, target.uid]));
    const calls = await page.evaluate(() => (window as any).fixtureCalls);
    expect(calls.StartTerminalSession).toBeUndefined();
    expect(calls.CheckShellTarget).toBeUndefined();
});
