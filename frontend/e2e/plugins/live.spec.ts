import { expect, test, type Page } from '@playwright/test';
import { catalog, launch, nextControl } from './bridge';

async function settings(page: Page) {
    const more = page.getByRole('button', { name: 'More', exact: true });
    const navigation = page.getByRole('button', { name: 'Toggle navigation' });
    await expect(navigation).toBeVisible();
    if (!(await more.isVisible())) await navigation.click();
    await more.click();
    await page.getByRole('menu').getByText('Settings').click();
    await page.locator('nav').getByText('Plugins', { exact: true }).click();
}

async function confirmDisable(page: Page) {
    const dialog = page.getByRole('dialog', { name: /^Disable / });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Disable plugin' }).click();
    await expect(dialog).toHaveCount(0);
}

async function openExamples(page: Page) {
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    await panel.getByRole('button', { name: 'Add plugin', exact: true }).click();
    await panel.getByText(/Offline examples/).click();
}

async function localManager(page: Page) {
    await launch(page, 'pods');
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const add = panel.getByRole('button', { name: 'Advanced', exact: true });
    await add.click();
    const file = panel.getByRole('button', { name: /Choose a file/ });
    const review = panel.getByRole('region', { name: 'Review plugin' });
    const row = panel.getByRole('listitem', { name: 'Incident Notes' });
    const choose = async (name: string, content: string) => {
        const picker = page.waitForEvent('filechooser');
        await file.click();
        await (await picker).setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
    };
    const chooseNotes = () => choose('notes.json', JSON.stringify({
        id: 'incident-notes', api: { min: 1, max: 1 },
        contribution: { kind: 'text-editor', languages: ['yaml', 'plaintext'], permissions: ['storage.draft'] },
    }));
    return { panel, add, review, row, choose, chooseNotes };
}

test('opens installed controls first and reviews a direct plugin URL without visiting Advanced', async ({ page }) => {
    await launch(page, 'pods');
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const add = panel.getByRole('button', { name: 'Add plugin' });
    const input = panel.getByRole('textbox', { name: 'Plugin URL' });
    const review = panel.getByRole('region', { name: 'Review plugin' });
    const url = 'https://plugins.example/notes.json';
    await expect(panel.getByRole('switch')).toHaveCount(15);
    await expect(panel.getByRole('tablist')).toHaveCount(0);
    await expect(panel.getByRole('article')).toHaveCount(0);
    await add.click();
    await expect(input).toBeFocused();
    await expect(panel.getByRole('article')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await input.fill('http://example.org/source.tar.gz');
    await input.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('HTTPS');
    await input.fill('  ' + url + '  ');
    await input.press('Enter');
    await expect(review).toContainText(url);
    await expect(review).toContainText('Publisher unverified');
    await expect(review).not.toContainText('Kubikles catalog');
    await review.getByRole('button', { name: 'Back' }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(url);
    await input.press('Escape');
    await expect(add).toBeFocused();
    await expect(panel.getByRole('switch')).toHaveCount(15);
    await add.click();
    await input.fill(url);
    await panel.getByRole('button', { name: 'Continue' }).click();
    await review.getByRole('button', { name: 'Install plugin' }).click();
    const row = panel.getByRole('listitem', { name: 'Incident Notes' });
    await expect(row.getByRole('switch')).not.toBeChecked();
    await expect(row).toContainText('SHA ');
    await expect(row).toContainText(url);
    await row.getByRole('button', { name: 'Check for update' }).click();
    await expect(row).toContainText('Up to date');
});

test('selects a release asset, shows provenance, reviews grants and restores the prior download', async ({ page }) => {
    await page.setViewportSize({ width: 590, height: 630 });
    await launch(page, 'pods');
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    await panel.getByRole('button', { name: 'Add plugin' }).click();
    const input = panel.getByRole('textbox', { name: 'Plugin URL' });
    const review = panel.getByRole('region', { name: 'Review plugin' });
    const wasm = panel.getByRole('button', { name: /name.wasm/ });
    const file = panel.getByRole('button', { name: /notes.json/ });
    const row = panel.getByRole('listitem', { name: 'Incident Notes' });
    const repo = 'https://github.com/example/tools';
    await input.fill(repo);
    await expect(panel.getByText('Latest GitHub release · example/tools')).toBeVisible();
    await input.press('Enter');
    await expect(file).toBeFocused();
    await expect(wasm).toContainText('Executable');
    await panel.getByRole('button', { name: 'Change URL' }).click();
    await expect(input).toHaveValue(repo);
    await input.press('Enter');
    await wasm.click();
    await expect(review).toContainText('Run WebAssembly');
    await expect(review).toContainText('example/tools · v1.0.0 · name.wasm');
    await review.getByRole('button', { name: 'Back' }).click();
    await expect(wasm).toBeFocused();
    await file.click();
    await expect(review).toContainText('SHA-256 matches the GitHub release asset');
    await expect(review.getByText('Publisher unverified')).toBeVisible();
    await review.getByText('Technical details').click();
    await expect(review).toContainText(repo + '/releases/tag/v1.0.0');
    await expect(review).toContainText('assets.example');
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await review.getByRole('button', { name: 'Install plugin' }).click();
    await expect(row.getByRole('switch')).not.toBeChecked();
    await row.getByRole('checkbox').click();
    await expect(row.getByRole('checkbox')).toBeChecked();
    await row.getByRole('switch').click();
    await expect(row.getByRole('switch')).toBeChecked();
    await row.getByRole('button', { name: 'Pin version' }).click();
    const update = row.getByRole('button', { name: 'Check for update' });
    await expect(update).toHaveCount(0);
    await row.getByRole('button', { name: 'Unpin' }).click();
    await update.click();
    await expect(review).toContainText('Installed v1.0.0 → v1.1.0');
    await expect(review.locator('.plugin-identity')).toHaveCount(2);
    await expect(review.getByText('Allowed → Off after install')).toBeVisible();
    await expect(review).toContainText('Currently allowed');
    await expect(review.getByText('New', { exact: true })).toBeVisible();
    await review.getByRole('button', { name: 'Update plugin' }).click();
    await expect(row.getByRole('switch')).not.toBeChecked();
    await expect(row.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await row.getByRole('button', { name: /Roll back to v1.0.0/ }).click();
    await expect(review).toContainText('Removed');
    await review.getByRole('button', { name: 'Roll back', exact: true }).click();
    await expect(row).toContainText('example/tools · v1.0.0');
    await expect(row.getByRole('checkbox')).not.toBeChecked();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('finds an operational task, pins an older release, reviews new access and rolls back', async ({ page }) => {
    await launch(page, 'pods');
    await settings(page);
    await openExamples(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const updates = panel.getByRole('button', { name: /Updates/ });
    const incident = panel.getByRole('article', { name: 'Incident Notes' });
    const row = panel.getByRole('listitem', { name: 'Incident Notes' });
    const review = panel.getByRole('region', { name: 'Review plugin' });
    const search = panel.getByRole('searchbox', { name: 'Search plugins' });
    await expect(panel.getByRole('button', { name: /Choose a file|Local Git|Open folder/ })).toHaveCount(0);
    await expect(updates).toHaveCount(0);
    await search.fill('handoff');
    await expect(panel.getByRole('article')).toHaveCount(1);
    await expect(incident).toContainText('Save drafts');
    await incident.getByRole('button', { name: 'Review & install' }).click();
    await expect(review).toContainText('Kubikles catalog · v1.1.0 · SHA-256 checked');
    await expect(review).toContainText('Copy to clipboard');
    await expect(review).toContainText('Compatible with this desktop');
    await expect(panel.getByRole('button', { name: 'Advanced' })).toHaveCount(0);
    await review.getByRole('combobox', { name: 'Version' }).selectOption('1.0.0');
    await expect(review).toContainText('Write in YAML');
    await expect(review).not.toContainText('Copy to clipboard');
    await review.getByText('Technical details').click();
    const old = catalog.find(p => p.name === 'Incident Notes')!.releases.find(r => r.version === '1.0.0')!;
    await expect(review.getByText(old.revision)).toBeVisible();
    await review.getByRole('button', { name: 'Install plugin' }).click();
    await expect(panel.getByRole('button', { name: 'Add plugin' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Incident Notes' })).toBeFocused();
    await expect(row.getByRole('switch')).not.toBeChecked();
    await expect(row.getByRole('checkbox')).not.toBeChecked();
    await row.getByRole('checkbox').check();
    await row.getByRole('switch').click();
    await expect(row.getByRole('switch')).toBeChecked();
    await row.getByRole('button', { name: 'Pin version' }).click();
    await expect(row).toContainText('Pinned to v1.0.0');
    await expect(row.getByRole('button', { name: 'Review update' })).toHaveCount(0);
    await expect(updates).toContainText('1');
    await updates.click();
    await expect(incident).toContainText('v1.0.0 → v1.1.0');
    await expect(incident).toContainText('Adds Copy to clipboard');
    await expect(incident.getByRole('button', { name: 'Review update' })).toHaveCount(0);
    await incident.getByRole('button', { name: 'Unpin' }).click();
    await incident.getByRole('button', { name: 'Review update' }).click();
    await expect(review).toContainText('Permission changes');
    await expect(review.getByText('New', { exact: true })).toBeVisible();
    await expect(review.getByText('Currently allowed')).toBeVisible();
    await expect(review).toContainText('clears its grants');
    await review.getByRole('button', { name: 'Update plugin' }).click();
    await expect(row).toContainText('Kubikles catalog · v1.1.0');
    await expect(row.getByRole('checkbox')).toHaveCount(2);
    await expect(row.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await expect(row.getByRole('switch')).not.toBeChecked();
    await row.getByRole('button', { name: 'Pin version' }).click();
    await expect(row.getByRole('button', { name: /Roll back/ })).toHaveCount(0);
    await row.getByRole('button', { name: 'Unpin' }).click();
    await row.getByRole('button', { name: /Roll back to v1.0.0/ }).click();
    await expect(review.getByText('Removed', { exact: true })).toBeVisible();
    await review.getByRole('button', { name: 'Roll back', exact: true }).click();
    await expect(row).toContainText('Kubikles catalog · v1.0.0');
    await expect(row.getByRole('checkbox')).toHaveCount(1);
    await expect(row.getByRole('checkbox')).not.toBeChecked();
    await expect(row.getByRole('switch')).not.toBeChecked();
    await row.getByRole('button', { name: 'Remove…' }).click();
    await expect(row).toContainText('pin, permissions and saved releases');
    await row.getByRole('button', { name: 'Remove plugin' }).click();
    await expect(row).toHaveCount(0);
    await expect(updates).toHaveCount(0);
});

test('uses Settings search for an uninstalled tool and preserves the query on cancel', async ({ page }) => {
    await launch(page, 'pods');
    await settings(page);
    await openExamples(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const search = panel.getByRole('searchbox', { name: 'Search plugins' });
    await search.fill('not-a-plugin');
    await expect(panel).toContainText('No plugins match');
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(panel.getByRole('article')).toHaveCount(3);
    await page.locator('nav').getByText('App', { exact: true }).click();
    await page.keyboard.press('Control+f');
    const settingsSearch = page.getByRole('textbox', { name: 'Search settings' });
    await settingsSearch.fill('camelCase');
    const article = panel.getByRole('article', { name: 'Resource Name' });
    await expect(article).toContainText('Executable');
    await article.getByRole('button').click();
    const review = panel.getByRole('region', { name: 'Review plugin' });
    await expect(review).toContainText('no file, network or cluster access');
    await page.keyboard.press('Escape');
    await expect(article.getByRole('button')).toBeFocused();
    await expect(settingsSearch).toHaveValue('camelCase');
    await article.getByRole('button').click();
    await review.getByRole('button', { name: 'Install plugin' }).click();
    await expect(settingsSearch).toHaveValue('');
    await expect(panel.getByRole('switch', { name: 'Resource Name' })).not.toBeChecked();
});

test('refuses a mismatched checksum, retries and fits the complete review in a narrow pane', async ({ page }) => {
    await page.setViewportSize({ width: 590, height: 630 });
    await launch(page, 'pods');
    await settings(page);
    await openExamples(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const review = panel.getByRole('region', { name: 'Review plugin' });
    await page.evaluate(() => {
        const app = (window as any).kubikles.app;
        // Read the handler behind the bridge proxy before replacing it.
        const preview = Object.getOwnPropertyDescriptor(app, 'PreviewLocalPluginRelease')!.value;
        Object.assign(window, { restorePreview: () => { app.PreviewLocalPluginRelease = preview; } });
        app.PreviewLocalPluginRelease = async (...args: unknown[]) => {
            const p = await preview(...args);
            p.local.revision = '0'.repeat(64);
            return p;
        };
    });
    await expect(panel.getByRole('article')).toHaveCount(3);
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.getByRole('article', { name: 'Incident Notes' }).getByRole('button').click();
    await expect(review.getByRole('alert')).toContainText('checksum changed');
    await expect(review.getByRole('button', { name: 'Install plugin' })).toHaveCount(0);
    await page.evaluate(() => (window as any).restorePreview());
    await review.getByRole('button', { name: 'Retry' }).click();
    await review.getByText('Technical details').click();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await review.getByRole('button', { name: 'Install plugin' }).click();
    const row = panel.getByRole('listitem', { name: 'Incident Notes' });
    await expect(row.getByRole('button', { name: 'Change version…' })).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('recovers a catalog load failure without hiding installed controls or bypassing policy', async ({ page }) => {
    await launch(page, 'pods');
    await page.evaluate(() => {
        const app = (window as any).kubikles.app;
        const get = Object.getOwnPropertyDescriptor(app, 'GetLocalPluginManager')!.value;
        app.GetLocalPluginManager = () => { throw new Error('Storage offline'); };
        Object.assign(window, { retryCatalog: () => {
            app.GetLocalPluginManager = () => {
                const manager = get();
                manager.catalog[0].readOnlyReason = 'Disabled by KUBIKLES_DISABLE_PLUGINS';
                return manager;
            };
        } });
    });
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    await expect(panel.getByRole('alert')).toContainText('Storage offline');
    await expect(panel.getByRole('switch')).toHaveCount(15);
    await page.evaluate(() => (window as any).retryCatalog());
    await panel.getByRole('button', { name: 'Retry' }).click();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await openExamples(page);
    const blocked = panel.getByRole('article', { name: catalog[0].name });
    await expect(blocked).toContainText('Disabled by KUBIKLES_DISABLE_PLUGINS');
    await expect(blocked.getByRole('button')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Review & install' })).toHaveCount(2);
});

test('keeps a damaged release inactive until its record is explicitly cleared', async ({ page }) => {
    await launch(page, 'pods');
    await page.evaluate(() => {
        const app = (window as any).kubikles.app;
        const get = Object.getOwnPropertyDescriptor(app, 'GetLocalPluginManager')!.value;
        let missing = true;
        app.GetLocalPluginManager = () => {
            const manager = get();
            if (missing) {
                manager.catalog[0].missingRevision = 'broken';
                manager.problems = ['The installed release could not be verified'];
            }
            return manager;
        };
        app.RemoveLocalPlugin = (id: string, revision: string) => {
            if (id !== get().catalog[0].id || revision !== 'broken') throw new Error('Wrong record');
            missing = false;
            return app.GetPlugins();
        };
    });
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const damaged = panel.getByRole('article', { name: catalog[0].name });
    await expect(panel.getByRole('alert')).toContainText('could not be verified');
    await panel.getByRole('button', { name: /Updates/ }).click();
    await expect(damaged.getByRole('button', { name: 'Review & install' })).toHaveCount(0);
    await damaged.getByRole('button', { name: 'Remove record…' }).click();
    await damaged.getByRole('button', { name: 'Cancel' }).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await damaged.getByRole('button', { name: 'Remove record…' }).click();
    await damaged.getByRole('button', { name: 'Clear version history' }).click();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: /Updates/ })).toHaveCount(0);
    await openExamples(page);
    await expect(damaged.getByRole('button', { name: 'Review & install' })).toBeEnabled();
});

test('explains invalid files and cancels local plugin review without installing', async ({ page }) => {
    const { panel, add, review, row, choose, chooseNotes } = await localManager(page);
    await choose('large.json', ' '.repeat(65537));
    await expect(panel.getByRole('alert')).toContainText('64 KiB');
    await choose('bad.json', '{}');
    await expect(panel.getByRole('alert')).toContainText('Unsupported file');
    await chooseNotes();
    await expect(review).toBeFocused();
    await expect(review).toContainText('YAML, Plain Text');
    await expect(review).toContainText('Save drafts');
    await expect(review).toContainText('Installs disabled');
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
    await expect(row).toHaveCount(0);
});

test('keeps folder actions and source selection inside the current Settings search', async ({ page, browserName }) => {
    const next = () => nextControl(page, browserName);
    await launch(page, 'pods');
    await settings(page);
    await page.keyboard.press('Control+f');
    const search = page.getByRole('textbox', { name: 'Search settings' });
    await search.fill('clipboard');
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const add = panel.getByRole('button', { name: 'Advanced' });
    const git = panel.getByRole('button', { name: /Local Git checkout/ });
    await expect(panel.getByRole('switch')).toHaveCount(1);
    await expect(git).toHaveCount(0);
    await add.click();
    await next();
    await next();
    await expect(panel.getByRole('button', { name: 'Open folder' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
    await expect(search).toHaveValue('clipboard');
    await add.press('Enter');
    await expect(panel.getByRole('button', { name: /Choose a file/ })).toBeFocused();
    await next();
    await expect(git).toBeFocused();
    await page.keyboard.press('Enter');
    const review = panel.getByRole('region', { name: 'Review plugin' });
    await expect(review).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
    await expect(search).toHaveValue('clipboard');
    await add.click();
    await git.click();
    await review.getByRole('button', { name: 'Install plugin' }).click();
    await expect(search).toHaveValue('');
    await expect(panel.getByRole('button', { name: 'Resource Name', exact: true })).toBeFocused();
    await expect(panel.getByRole('switch', { name: 'Resource Name' })).not.toBeChecked();
});

test('recovers from a cancelled or failed Git selection and keeps the review on install failure', async ({ page }) => {
    const { panel, review, chooseNotes, row, add } = await localManager(page);
    const git = panel.getByRole('button', { name: /Local Git checkout/ });
    await page.evaluate(() => {
        const app = (window as any).kubikles.app;
        let cancelled = false;
        app.PreviewLocalPluginFromGit = () => {
            if (cancelled) throw new Error('Choose a regular file tracked in HEAD.');
            cancelled = true;
            return null;
        };
        app.InstallLocalPlugin = () => { throw new Error('The folder is read-only.'); };
    });
    await git.click();
    await expect(git).toBeFocused();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await git.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('tracked in HEAD');
    await chooseNotes();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await review.getByRole('button', { name: 'Install plugin' }).click();
    await expect(review.getByRole('alert')).toContainText('read-only');
    await expect(review.getByRole('heading', { name: 'Incident Notes' })).toBeVisible();
    await review.getByRole('button', { name: 'Cancel' }).click();
    await expect(row).toHaveCount(0);
    await expect(add).toBeFocused();
});

test('wraps long Git metadata in a narrow pane and prevents a second install while saving', async ({ page }) => {
    await page.setViewportSize({ width: 590, height: 630 });
    const { panel, review } = await localManager(page);
    const git = panel.getByRole('button', { name: /Local Git checkout/ });
    await page.evaluate(() => {
        const app = (window as any).kubikles.app;
        const plugin = {
            id: 'local:tool', name: 'Name tool', description: 'Format text.',
            live: true, apiVersion: 1, active: false, enabled: false, readOnlyReason: '',
            permissions: { 'wasm.execute': false },
            local: {
                id: 'tool', kind: 'wasm-tool', file: 'local-tool.wasm', revision: 'd'.repeat(64),
                git: { repository: 'my-repo', path: 'tools/' + 'x'.repeat(155) + '.wasm', commit: 'e'.repeat(64) },
            },
        };
        app.PreviewLocalPluginFromGit = () => ({ plugin, token: 'pending' });
        app.InstallLocalPluginFromGit = () => new Promise(resolve => {
            Object.assign(window, { finishInstall: () => resolve([plugin]), calls: ((window as any).calls ?? 0) + 1 });
        });
    });
    await git.click();
    await review.getByText('Technical details').click();
    await expect(review.getByText('d'.repeat(64))).toBeVisible();
    await expect(review.getByText('e'.repeat(64))).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const install = review.getByRole('button', { name: 'Install plugin' });
    await install.focus();
    await install.press('Enter');
    await expect(review.getByRole('button', { name: 'Applying…' })).toBeDisabled();
    await expect(review.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(review).toBeVisible();
    expect(await page.evaluate(() => (window as any).calls)).toBe(1);
    await page.evaluate(() => (window as any).finishInstall());
    await expect(panel.getByRole('button', { name: 'Name tool' })).toBeFocused();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('adds an isolated local editor to the palette and removes it live', async ({ page }) => {
    const { panel, review, row, chooseNotes } = await localManager(page);
    await chooseNotes();
    await review.getByRole('button', { name: 'Install plugin' }).click();
    await expect(row.getByRole('button', { name: 'Incident Notes' })).toBeFocused();
    await expect(row.getByRole('switch')).not.toBeChecked();
    await expect(row.getByRole('checkbox')).not.toBeChecked();
    await expect(row.getByText('local-incident-notes.json')).toBeVisible();
    await row.getByRole('checkbox').click();
    await expect(row.getByRole('checkbox')).toBeChecked();
    await row.getByRole('switch').click();
    await expect(row.getByRole('switch')).toHaveAccessibleDescription(/Currently Active/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Shift+p');
    const search = page.getByPlaceholder('Search resources...');
    await search.fill('incident notes');
    await search.press('Enter');
    const editor = page.locator('.monaco-editor .view-lines');
    await expect(editor).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Incident Notes' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeDisabled();
    await editor.click();
    await page.keyboard.type('rollout');
    await expect(editor).toContainText('rollout');
    const draft = () => page.evaluate(() => localStorage.getItem('kubikles.local:incident-notes.content'));
    expect(await draft()).toBe('rollout');
    expect(await page.evaluate(() => localStorage.getItem('kubikles.scratchpad.content'))).toBe('saved-draft');
    await settings(page);
    await panel.getByRole('button', { name: 'Advanced', exact: true }).click();
    await panel.getByRole('button', { name: 'Preview rescan' }).click();
    const scan = panel.getByRole('region', { name: 'Review folder rescan' });
    await expect(scan).toContainText('1 unchanged');
    await expect(scan).toContainText('other.yaml');
    await expect(editor).toContainText('rollout');
    await scan.getByRole('button', { name: 'Apply rescan' }).click();
    await expect(scan).toHaveCount(0);
    await expect(panel.getByText(/other.yaml/)).toBeVisible();
    await expect(editor).toContainText('rollout');
    await row.getByRole('button', { name: 'Incident Notes' }).click();
    await row.getByRole('button', { name: 'Remove…' }).click();
    await row.getByRole('button', { name: 'Cancel' }).click();
    await expect(row.getByRole('switch')).toBeChecked();
    await row.getByRole('button', { name: 'Remove…' }).click();
    await row.getByRole('button', { name: 'Remove plugin' }).click();
    await expect(row).toHaveCount(0);
    await expect(editor).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('kubikles_active_view'))).toBe('pods');
    expect(await draft()).toBe('rollout');
});

test('reviews Git provenance, installs disabled and runs a tool only with permission', async ({ page }) => {
    const { panel, review, choose } = await localManager(page);
    const tool = panel.getByRole('listitem', { name: 'Resource Name' });
    await choose('name.wasm', '\0asm');
    await expect(review).toContainText('Executable tool');
    await expect(review).toContainText('name.wasm · Manual import');
    await expect(review.getByText('Local Git', { exact: true })).toHaveCount(0);
    await review.getByRole('button', { name: 'Back' }).click();
    await expect(panel.getByRole('button', { name: /Choose a file/ })).toBeFocused();
    await panel.getByRole('button', { name: /Local Git checkout/ }).click();
    await expect(review).toContainText('tools/name.wasm');
    await expect(review.getByText('b'.repeat(40))).toBeVisible();
    await expect(review.getByText('Run WebAssembly', { exact: true })).toBeVisible();
    await expect(review.getByText('c'.repeat(64))).not.toBeVisible();
    await review.getByText('Technical details').click();
    await expect(review.getByText('c'.repeat(64))).toBeVisible();
    await review.getByRole('button', { name: 'Install plugin' }).click();
    await expect(tool.getByRole('switch')).not.toBeChecked();
    await expect(tool.getByRole('checkbox')).not.toBeChecked();
    await tool.getByRole('switch').click();
    await expect(tool).toContainText('Allow Run WebAssembly');
    await tool.getByRole('checkbox').click();
    await expect(tool.getByRole('switch')).toHaveAccessibleDescription(/Currently Active/);
    await page.keyboard.press('Escape');
    await page.getByText('Diagnostics', { exact: true }).click();
    await page.getByText('Resource Name', { exact: true }).first().click();
    const input = page.getByRole('textbox', { name: 'Input', exact: true });
    const run = page.getByRole('button', { name: 'Run', exact: true });
    const output = page.getByLabel('Output', { exact: true });
    await expect(page.locator('.wasm-review')).toContainText('tools/name.wasm');
    await expect(page.locator('.wasm-review')).toContainText('16 KiB');
    await page.locator('.wasm-review summary').click();
    await expect(page.locator('.wasm-review')).toContainText('c'.repeat(64));
    await expect(page.locator('.wasm-review')).toContainText('b'.repeat(40));
    await run.click();
    await expect(output).toContainText('empty text');
    await input.fill('én'.repeat(10));
    await run.click();
    await expect(page.locator('.wasm-pair').getByRole('alert')).toContainText('Invalid run');
    await input.fill('é'.repeat(8192));
    await expect(run).toBeEnabled();
    await input.fill('é'.repeat(8193));
    await expect(run).toBeDisabled();
    await input.fill('Hello World');
    await expect(output).toContainText('Run the tool');
    await run.click();
    await expect(output).toHaveText('hello-world');
    await input.fill('other');
    await expect(output).toContainText('Run the tool');
    await input.fill('Hello World');
    await run.click();
    await expect(output).toHaveText('hello-world');
    await page.locator('#workspace-navigation').getByText('Pods', { exact: true }).click();
    await expect(input).toHaveCount(0);
    await page.locator('#workspace-navigation').getByText('Resource Name', { exact: true }).click();
    await expect(input).toHaveValue('');
    await expect(output).toContainText('Run the tool');
    await settings(page);
    await tool.getByRole('checkbox').click();
    await expect(run).toHaveCount(0);
    await expect(tool).toContainText('Allow Run WebAssembly');
});

test('installs an offline example and clears a retained scan only when the authorized rule set changes', async ({ page }) => {
    await launch(page, 'issue-detector');
    await page.getByRole('button', { name: 'Scan', exact: true }).click();
    const results = page.getByText('42 rules', { exact: true });
    await expect(results).toBeVisible();
    await settings(page);
    await openExamples(page);
    const notes = page.getByRole('article', { name: 'Incident Notes' }).getByRole('button');
    const review = page.getByRole('region', { name: 'Review plugin' });
    await notes.click();
    await expect(review).toContainText('Incident Notes');
    await review.getByRole('button', { name: 'Back' }).click();
    await expect(notes).toBeFocused();
    await page.getByRole('article', { name: 'Team Ownership' }).getByRole('button').click();
    await expect(review).toContainText('.metadata.labels.team');
    await expect(review).toContainText('Read workload labels');
    await review.getByRole('button', { name: 'Install plugin' }).click();
    const rule = page.getByRole('listitem', { name: 'Team Ownership' });
    await rule.getByRole('switch').click();
    await expect(rule.getByText(/Allow label access/)).toBeVisible();
    await expect(results).toHaveCount(1);
    await rule.getByRole('checkbox').click();
    await expect(rule.getByRole('switch')).toHaveAccessibleDescription(/Currently Active/);
    await expect(results).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Scan', exact: true }).click();
    await expect(results).toBeVisible();
    await settings(page);
    await rule.getByRole('checkbox').click();
    await expect(results).toHaveCount(0);
    await expect(rule.getByText(/Allow label access/)).toBeVisible();
});

test('finds permissions from Settings and restores disclosures when search clears', async ({ page }) => {
    await launch(page, 'pods');
    await settings(page);
    await page.locator('nav').getByText('App', { exact: true }).click();
    await page.keyboard.press('Control+f');
    const search = page.getByRole('textbox', { name: 'Search settings' });
    await expect(search).toBeFocused();
    await search.fill('clipboard');
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const scratch = panel.getByRole('button', { name: 'Scratch Pad' });
    await expect(panel.getByRole('switch')).toHaveCount(1);
    await expect(scratch).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByText('When disabled')).toBeVisible();
    await expect(panel.getByRole('checkbox', { name: /Copy to clipboard/ })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue('');
    await expect(panel.getByRole('switch')).toHaveCount(15);
    await expect(scratch).toHaveAttribute('aria-expanded', 'false');
    await scratch.click();
    await expect(panel.getByRole('switch', { name: 'Scratch Pad' })).toBeChecked();
    await search.fill('pinned Helm tabs');
    await expect(panel.getByRole('button', { name: 'Helm' })).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(scratch).toHaveAttribute('aria-expanded', 'true');
    await search.fill('no-such-plugin');
    await expect(page.getByText('No matching settings.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(scratch).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
});

test('fits the desktop list and keeps current activation separate from both restart choices', async ({ page }) => {
    await launch(page, 'pods');
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    await expect(panel.getByRole('switch')).toHaveCount(15);
    expect(await panel.evaluate(el => el.parentElement!.scrollHeight <= el.parentElement!.clientHeight)).toBe(true);
    for (const [width, height] of [[1024, 735], [790, 670], [590, 630]]) {
        await page.setViewportSize({ width, height });
        expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    const ai = panel.getByRole('switch', { name: 'AI Assistant' });
    const companion = panel.getByRole('switch', { name: 'Companion' });
    await companion.focus();
    await page.keyboard.press('ArrowUp');
    await expect(ai).toBeFocused();
    await page.keyboard.press('Space');
    await expect(ai).toBeChecked();
    await expect(ai).toHaveAccessibleDescription(/Currently Inactive.*Restart to enable/);
    await page.keyboard.press('ArrowDown');
    await expect(companion).toBeFocused();
    await page.keyboard.press('Space');
    await expect(companion).not.toBeChecked();
    await expect(companion).toHaveAccessibleDescription(/Currently Active.*Restart to disable/);
    await expect(panel.getByText('Restart to disable')).toBeInViewport();
    await expect(panel.getByText('2 pending restart')).toBeAttached();
    await page.keyboard.press('Space');
    await expect(companion).toBeChecked();
    await expect(panel.getByText('Restart to disable')).toHaveCount(0);
});

test('holds focus through a save and lets an inactive tool change its permissions', async ({ page }) => {
    await launch(page, 'pods', 'delayed');
    await settings(page);
    const toggle = page.getByRole('switch', { name: 'Scratch Pad' });
    const copy = page.getByRole('checkbox', { name: /Copy to clipboard/ });
    await toggle.focus();
    await page.keyboard.press('Space');
    await confirmDisable(page);
    await expect(copy).toBeDisabled();
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Space');
    await page.evaluate(() => (window as any).finishSave());
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeFocused();
    await expect(copy).toBeEnabled();
    await copy.uncheck();
    await page.keyboard.press('Escape');
    await settings(page);
    await expect(toggle).not.toBeChecked();
    await expect(copy).not.toBeChecked();
    await toggle.click();
    await page.evaluate(() => (window as any).finishSave());
    await expect(toggle).toBeChecked();
    await expect(copy).not.toBeChecked();
});

test('allows inspection on a managed server without offering edits', async ({ page }) => {
    await launch(page, 'pods', 'managed');
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    await expect(panel.getByRole('tablist')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Advanced' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Add plugin' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Open folder' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Rescan' })).toHaveCount(0);
    await expect(panel.getByText(/save automatically/)).toHaveCount(0);
    await expect(panel.getByText('Managed on the server').first()).toBeVisible();
    await expect(panel.getByRole('switch', { disabled: true })).toHaveCount(15);
    await expect(panel.getByRole('checkbox', { disabled: true })).toHaveCount(13);
    await expect(panel.getByRole('checkbox', { disabled: true, name: /Discover services/i })).toHaveCount(2);
    await expect(panel.getByRole('checkbox', { disabled: true, name: /Query metrics/i })).toHaveCount(2);
    await panel.getByRole('button', { name: 'Flow Timeline' }).click();
    await expect(panel.getByText('The timeline and its shortcut in pod details disappear.')).toBeVisible();
});

test('lets the user turn off an incompatible plugin and skips its locked switch', async ({ page }) => {
    await launch(page, 'pods', 'incompatible');
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const timeline = panel.getByRole('switch', { name: 'Flow Timeline' });
    const alert = panel.getByRole('alert').filter({ hasText: /incompatible/ });
    await expect(alert).toHaveText(/The backend is still active/);
    await expect(panel.getByRole('checkbox', { name: /Read pod error logs/ })).toBeDisabled();
    await timeline.click();
    await expect(timeline).not.toBeChecked();
    await expect(timeline).toBeDisabled();
    await expect(alert).not.toContainText('still active');
    await panel.getByRole('switch', { name: 'Embedded Browser' }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(panel.getByRole('switch', { name: 'Helm' })).toBeFocused();
});

test('updates permissions and removes pinned details without a restart or unexpected navigation', async ({ page }) => {
    await launch(page, 'helmreleases');
    await page.getByText('test-release', { exact: true }).first().click();
    const tab = page.getByRole('tab', { name: /test-release/ });
    await tab.click({ button: 'right' });
    await page.getByText('Pin Tab', { exact: true }).click();
    const uninstall = page.getByTitle('Uninstall', { exact: true });
    await expect(uninstall).toBeEnabled();
    await settings(page);
    const manage = page.getByRole('checkbox', { name: 'Manage releases', exact: true });
    await expect(manage).toHaveAccessibleDescription(/Upgrade, roll back/);
    await manage.click();
    await expect(uninstall).toBeDisabled();
    const helm = page.getByRole('switch', { name: 'Helm', exact: true });
    await helm.click();
    await confirmDisable(page);
    await expect(tab).toHaveCount(0);
    const sources = page.getByText('Chart Sources', { exact: true });
    await expect(sources).toHaveCount(0);
    const currentView = () => page.evaluate(() => localStorage.getItem('kubikles_active_view'));
    await expect.poll(currentView).toBe('pods');
    await helm.click();
    await expect(sources).toHaveCount(1);
    expect(await currentView()).toBe('pods');
    await page.getByRole('switch', { name: 'AI Assistant' }).click();
    await expect(page.getByText('Restart to enable')).toBeVisible();
});

test('keeps saved drafts separate from temporary notes and applies clipboard changes live', async ({ page }) => {
    await launch(page, 'scratchpad');
    const editor = page.locator('.monaco-editor .view-lines');
    await expect(editor).toContainText('saved-draft');
    await settings(page);
    const storage = page.getByRole('checkbox', { name: 'Save drafts', exact: true });
    await page.getByRole('checkbox', { name: 'Copy to clipboard', exact: true }).click();
    await storage.click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeDisabled();
    await expect(page.getByText(/Temporary ·/)).toBeVisible();
    await expect(editor).not.toContainText('saved-draft');
    await editor.click();
    await page.keyboard.type('temporary-note');
    await expect(editor).toContainText('temporary-note');
    expect(await page.evaluate(() => localStorage.getItem('kubikles.scratchpad.content'))).toBe('saved-draft');
    await settings(page);
    await storage.click();
    await expect(editor).toContainText('saved-draft');
    const pad = page.getByRole('switch', { name: 'Scratch Pad', exact: true });
    await pad.click();
    await confirmDisable(page);
    await expect(editor).toHaveCount(0);
    await pad.click();
    await expect(pad).toBeChecked();
    await page.keyboard.press('Escape');
    await page.getByText('Diagnostics', { exact: true }).click();
    await page.getByText('Scratch Pad', { exact: true }).click();
    await expect(editor).toContainText('saved-draft');
});

test('switches the certificate action without remounting an unsaved ConfigMap editor', async ({ page }) => {
    await launch(page, 'configmaps');
    await page.getByText('test-map', { exact: true }).first().click();
    const value = page.getByPlaceholder('Value', { exact: true });
    const draft = 'unsaved note\n-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----';
    await value.fill(draft);
    const badge = page.getByRole('button', { name: 'View certificate details' });
    await expect(badge).toBeVisible();
    await settings(page);
    const viewer = page.getByRole('switch', { name: 'Certificate Viewer' });
    await viewer.click();
    await confirmDisable(page);
    await expect(badge).toHaveCount(0);
    await expect(value).toHaveValue(draft);
    await viewer.click();
    await expect(badge).toBeVisible();
    await expect(value).toHaveValue(draft);
});

test('a broken lazy renderer leaves navigation and plugin controls available', async ({ page }) => {
    // Vite serves a source module in development and a hashed chunk after build.
    await page.route(/\/(?:plugins\/TextEditor\.tsx|assets\/TextEditor-[\w-]+\.js)(?:\?.*)?$/, route => route.abort());
    await launch(page, 'scratchpad');
    await expect(page.getByText(/Scratch Pad could not be displayed/)).toBeVisible();
    await settings(page);
    await page.getByRole('switch', { name: 'Scratch Pad', exact: true }).click();
    await confirmDisable(page);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('kubikles_active_view'))).toBe('pods');
    await expect(page.getByText(/Scratch Pad could not be displayed/)).toHaveCount(0);
});

test('pod shortcuts pass the right inputs and follow live activation and log permission changes', async ({ page }) => {
    await launch(page, 'pods');
    await page.getByText('example-pod', { exact: true }).first().click();
    const check = page.getByRole('button', { name: 'Check RBAC', exact: true });
    const timeline = page.getByRole('button', { name: 'Flow Timeline', exact: true });
    await check.click();
    await page.getByRole('button', { name: 'Check Permission' }).click();
    await expect(page.getByText('Access Allowed')).toBeVisible();
    await timeline.click();
    const analyze = page.getByRole('button', { name: 'Analyze', exact: true });
    await analyze.click();
    await expect(page.getByText('Pod error log', { exact: true })).toBeVisible();

    await settings(page);
    await page.getByRole('checkbox', { name: 'Read pod error logs', exact: true }).click();
    await expect(page.getByText('Pod error log', { exact: true })).toHaveCount(0);
    await page.getByRole('switch', { name: 'RBAC Checker' }).click();
    await confirmDisable(page);
    await page.keyboard.press('Escape');
    await expect(check).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: 'Include error logs' })).toBeDisabled();
    await analyze.click();
    await expect(page.getByText('Events only')).toBeVisible();

    await settings(page);
    await page.getByRole('switch', { name: 'Flow Timeline', exact: true }).click();
    await confirmDisable(page);
    await page.getByRole('switch', { name: 'RBAC Checker' }).click();
    await page.keyboard.press('Escape');
    await expect(timeline).toHaveCount(0);
    await expect(analyze).toHaveCount(0);
    await expect(check).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('kubikles_active_view'))).toBe('pods');
});

test('Pod Files applies permissions in a pinned tab and removes both entry points on disable', async ({ page }) => {
    await launch(page, 'pods');
    const menu = page.getByRole('button', { name: 'Actions for example-pod' });
    const files = page.getByRole('button', { name: 'Files', exact: true });
    const browser = page.getByRole('region', { name: 'Files in default/example-pod' });
    const toggle = page.getByRole('switch', { name: 'Pod Files' });
    const upload = browser.getByRole('button', { name: 'Upload file' });
    const download = browser.getByRole('button', { name: 'Download' });
    const folder = browser.getByRole('button', { name: 'New folder' });
    const remove = browser.getByRole('button', { name: 'Delete' });
    const hasDrop = () => page.evaluate(() => !!(window as any).podFiles.drop);
    await menu.click();
    await files.click();
    await browser.getByLabel('Allow helper if file tools are missing').check();
    await browser.getByRole('button', { name: 'Connect', exact: true }).click();
    await browser.getByText('info.txt').click();
    await expect(upload).toBeEnabled();
    await expect(remove).toBeEnabled();
    await download.click();
    expect(await page.evaluate(() => (window as any).podFiles.downloads)).toEqual([]);
    await browser.getByRole('button', { name: 'Choose destination' }).click();
    expect(await page.evaluate(() => (window as any).podFiles.downloads)).toEqual([['default', 'example-pod', 'app', '/info.txt']]);
    const tab = page.getByRole('tab', { name: /example-pod/ });
    await tab.click({ button: 'right' });
    await page.getByText('Pin Tab', { exact: true }).click();
    const listCount = () => page.evaluate(() => (window as any).podFiles.lists.length);
    await page.evaluate(() => {
        for (const fn of (window as any).podFiles.helpers) {
            fn({ context: 'example', namespace: 'default', pod: 'example-pod', container: 'app', helper: 'kk-file-helper' });
        }
    });
    const banner = browser.getByRole('status');
    await expect(banner).toContainText('Browsing kk-file-helper');
    await expect(banner).toContainText('Only mounted volumes are shared with app');
    await folder.click();
    await browser.getByPlaceholder('New folder name...').fill('unsaved');
    await settings(page);
    await page.getByRole('checkbox', { name: 'Change files', exact: true }).click();
    await expect(browser.getByPlaceholder('New folder name...')).toHaveCount(0);
    await expect(remove).toHaveCount(0);
    await expect(upload).toHaveCount(0);
    await expect(folder).toHaveCount(0);
    await expect(browser.getByText('File changes off', { exact: true })).toBeVisible();
    await expect.poll(hasDrop).toBe(false);
    await expect(download).toBeEnabled();
    await page.getByRole('checkbox', { name: 'Download files', exact: true }).click();
    await expect(download).toHaveCount(0);
    const helper = page.getByRole('checkbox', { name: 'Add a helper container' });
    await expect(helper).toHaveAccessibleDescription(/even browsing can add an ephemeral busybox:stable container/);
    const previousCount = await listCount();
    await helper.click();
    await expect(browser.getByText('Read only', { exact: true })).toBeVisible();
    await expect(banner).toHaveCount(0);
    await expect.poll(listCount).toBe(previousCount + 1);
    await toggle.click();
    await confirmDisable(page);
    await expect(tab).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => {
        const { progress, helpers } = (window as any).podFiles;
        return progress.size + helpers.size;
    })).toBe(0);
    await page.keyboard.press('Escape');
    await menu.click();
    await expect(files).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Shell', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'View Logs', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Details', exact: true }).click();
    const shortcut = page.getByRole('button', { name: 'Browse Files' });
    await expect(shortcut).toHaveCount(0);
    await settings(page);
    await toggle.click();
    await expect(helper).not.toBeChecked();
    await page.keyboard.press('Escape');
    await shortcut.click();
    await browser.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(browser.getByText('info.txt')).toBeVisible();
    await expect(browser.getByText('Read only', { exact: true })).toBeVisible();
    await expect.poll(hasDrop).toBe(false);
});

test('Pod Files stops a queued batch when disabled, even after re-enabling', async ({ page }) => {
    await launch(page, 'pods');
    await page.getByRole('button', { name: 'Actions for example-pod' }).click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.getByTestId('kubikles-link-confirm').getByRole('button', { name: 'Connect', exact: true }).click();
    const browser = page.getByRole('region', { name: 'Files in default/example-pod' });
    await browser.getByText('logs', { exact: true }).click();
    await browser.getByText('info.txt', { exact: true }).click();
    await browser.getByRole('button', { name: 'Delete' }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Delete 2 items?' });
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).podFiles.deletes.length)).toBe(1);
    await settings(page);
    const toggle = page.getByRole('switch', { name: 'Pod Files' });
    await toggle.click();
    await confirmDisable(page);
    await expect(browser).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toBeChecked();
    const deletes = await page.evaluate(async () => {
        const files = (window as any).podFiles;
        files.finishDelete();
        await new Promise(requestAnimationFrame);
        return files.deletes;
    });
    expect(deletes).toEqual([['default', 'example-pod', 'app', '/logs']]);
});

test('Pod Files routes desktop drops and progress to the right container and folder', async ({ page }) => {
    await launch(page, 'pods');
    for (const pod of ['example-pod', 'second-pod']) {
        await page.getByRole('button', { name: 'Actions for ' + pod }).click();
        await page.getByRole('button', { name: 'Files', exact: true }).click();
        await page.getByRole('region', { name: 'Files in default/' + pod }).getByRole('button', { name: 'Connect', exact: true }).click();
        await expect(page.getByRole('region', { name: 'Files in default/' + pod }).getByText('info.txt')).toBeVisible();
    }
    const second = page.getByRole('region', { name: 'Files in default/second-pod' });
    await second.getByText('logs', { exact: true }).dblclick();
    await expect.poll(() => page.evaluate(() => (window as any).podFiles.lists.at(-1))).toEqual(['default', 'second-pod', 'app', '/logs']);
    await expect(second).toHaveAttribute('data-file-drop-target', '');
    // Wails handles WebView2 file drags at the document element, after React.
    // Simulate that listener so stopping propagation would fail this test.
    const sendFileEvent = (type: 'dragover' | 'drop') => second.evaluate((el, name) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['test'], 'local.txt'));
        const box = el.getBoundingClientRect();
        const event = new DragEvent(name, {
            bubbles: true, cancelable: true, dataTransfer,
            clientX: box.left + 16, clientY: box.top + 16,
        });
        let received = false;
        const onFile = () => {
            received = true;
            el.classList.toggle('file-drop-target-active', name === 'dragover');
        };
        document.documentElement.addEventListener(name, onFile);
        el.dispatchEvent(event);
        document.documentElement.removeEventListener(name, onFile);
        return received;
    }, type);
    const hint = second.getByText('Drop files to upload to /logs');
    await expect(hint).toBeHidden();
    expect(await sendFileEvent('dragover')).toBe(true);
    await expect(hint).toBeVisible();
    expect(await sendFileEvent('drop')).toBe(true);
    await expect(hint).toBeHidden();
    await second.evaluate(async el => {
        const { drop, progress } = (window as any).podFiles;
        const box = el.getBoundingClientRect();
        await drop(1, 1, ['outside']);
        await drop(box.left + 16, box.top + 16, ['local.txt']);
        for (const fn of progress) fn({ context: 'example', namespace: 'default', pod: 'example-pod', container: 'app',
            operation: 'upload', fileName: 'first.txt', bytesTransferred: 10, totalBytes: 100 });
    });
    expect(await page.evaluate(() => (window as any).podFiles.uploads)).toEqual([]);
    await second.getByRole('button', { name: 'Upload 1' }).click();
    expect(await page.evaluate(() => (window as any).podFiles.uploads)).toEqual([['default', 'second-pod', 'app', 'local.txt', '/logs/']]);
    await expect(second.getByText('Uploading: first.txt')).toHaveCount(0);
    await page.getByRole('tab', { name: /example-pod/ }).click();
    await expect(page.getByText('Uploading: first.txt')).toBeVisible();
});

test('Pod Files on a managed server keeps browsing and hides native transfers', async ({ page }) => {
    await launch(page, 'pods', 'managed');
    await page.getByRole('button', { name: 'Actions for example-pod' }).click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.getByTestId('kubikles-link-confirm').getByRole('button', { name: 'Connect', exact: true }).click();
    const browser = page.getByRole('region', { name: 'Files in default/example-pod' });
    await browser.getByText('info.txt').click();
    await expect(browser.getByRole('button', { name: 'Upload file' })).toHaveCount(0);
    await expect(browser).not.toHaveAttribute('data-file-drop-target', '');
    await expect(browser.getByRole('button', { name: 'Download' })).toHaveCount(0);
    await expect(browser.getByRole('button', { name: 'New folder' })).toBeEnabled();
});

test('Ingress Forwarding keeps cleanup reachable and restores saved profiles without starting them', async ({ page }) => {
    await launch(page, 'ingresses');
    const manage = page.getByRole('button', { name: 'Manage ingress forwards' });
    const toggle = page.getByRole('switch', { name: 'Ingress Forwarding' });
    const grant = page.getByRole('checkbox', { name: 'Start forwarding', exact: true });
    const listeners = () => page.evaluate(() => (window as any).forwarding.listeners.size);
    const start = page.getByRole('button', { name: 'Start Dev', exact: true });
    const stop = page.getByRole('button', { name: 'Stop Dev', exact: true });
    await expect(page.getByText('public-api', { exact: true }).first()).toBeVisible();
    await manage.click();
    await start.click();
    await expect(stop).toBeEnabled();
    await settings(page);
    await toggle.click();
    await confirmDisable(page);
    const blocked = page.getByRole('alert').filter({ hasText: /Stop ingress forwards/ });
    await expect(blocked).toBeVisible();
    await expect(toggle).toBeChecked();
    await grant.click();
    await page.keyboard.press('Escape');
    await expect(page.getByText(/Starting forwards is off/)).toBeVisible();
    await stop.click();
    const retry = page.getByRole('button', { name: 'Retry cleanup Dev' });
    await expect(retry).toBeEnabled();
    await settings(page);
    await toggle.click();
    await confirmDisable(page);
    await expect(blocked).toBeVisible();
    await page.keyboard.press('Escape');
    await retry.click();
    await expect(start).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Reset local DNS' })).toBeEnabled();
    await settings(page);
    await toggle.click();
    await confirmDisable(page);
    await expect(toggle).not.toBeChecked();
    await expect.poll(listeners).toBe(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('kubikles_active_view'))).toBe('pods');
    await page.keyboard.press('Escape');
    await expect(page.getByText('Ingress Forwards', { exact: true })).toHaveCount(0);
    await page.getByText('Ingresses', { exact: true }).first().click();
    await expect(page.getByText('public-api', { exact: true }).first()).toBeVisible();
    await expect(manage).toHaveCount(0);
    await expect.poll(listeners).toBe(0);
    await settings(page);
    await toggle.click();
    await expect(grant).not.toBeChecked();
    await page.keyboard.press('Escape');
    await manage.click();
    await expect(start).toBeDisabled();
    await expect.poll(listeners).toBe(2);
    expect(await page.evaluate(() => (window as any).forwarding.starts)).toBe(1);
    await settings(page);
    await grant.click();
    await page.keyboard.press('Escape');
    await expect(start).toBeEnabled();
});

test('Multi-Pod Logs and Resource Diff can be switched independently', async ({ page }) => {
    await launch(page, 'multi-log-viewer');
    await expect(page.getByText('Select pods and fetch logs to view them here')).toBeVisible();
    await page.getByRole('button', { name: /Label/ }).click();
    await page.getByPlaceholder('app=nginx').fill('app=example');
    await page.getByRole('button', { name: 'Fetch Logs' }).click();
    await expect(page.getByText('Combined log output')).toBeVisible();
    await settings(page);
    const logs = page.getByRole('switch', { name: 'Multi-Pod Logs' });
    await logs.click();
    await confirmDisable(page);
    await page.keyboard.press('Escape');
    await page.getByText('Diagnostics', { exact: true }).click();
    await expect(page.getByText('Multi-Pod Logs', { exact: true })).toHaveCount(0);
    await page.getByText('Resource Diff', { exact: true }).click();
    await expect(page.getByText('Select two resources to compare')).toBeVisible();
    await settings(page);
    await logs.click();
    await page.getByRole('switch', { name: 'Resource Diff' }).click();
    await confirmDisable(page);
    await page.keyboard.press('Escape');
    await expect(page.getByText('Resource Diff', { exact: true })).toHaveCount(0);
    await page.getByText('Multi-Pod Logs', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Fetch Logs' })).toBeVisible();
});

test('Issue Detector retains a scan between views and releases its listener and results on disable', async ({ page }) => {
    const listeners = () => page.evaluate(() => (window as any).issueListeners.size);
    await launch(page, 'resource-diff');
    await expect(page.getByText('Select two resources to compare')).toBeVisible();
    expect(await listeners()).toBe(0);
    await page.getByText('Diagnostics', { exact: true }).click();
    const detector = page.getByText('Issue Detector', { exact: true }).first();
    await detector.click();
    await page.getByRole('button', { name: 'Scan', exact: true }).click();
    const results = page.getByText('42 rules', { exact: true });
    await expect(results).toBeVisible();
    await page.getByText('Multi-Pod Logs', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Fetch Logs' })).toBeVisible();
    expect(await listeners()).toBe(1);
    await detector.click();
    await expect(results).toBeVisible();
    await settings(page);
    const toggle = page.getByRole('switch', { name: 'Issue Detector', exact: true });
    await toggle.click();
    await confirmDisable(page);
    await expect.poll(listeners).toBe(0);
    await toggle.click();
    await page.keyboard.press('Escape');
    expect(await listeners()).toBe(0);
    await detector.click();
    await expect(page.getByText('Run a scan to detect issues in your cluster')).toBeVisible();
    expect(await listeners()).toBe(1);
    await expect(results).toHaveCount(0);
});

test('Embedded Browser keeps Stop reachable until cleanup succeeds and revokes text transfer live', async ({ page }) => {
    await page.route('http://localhost:52199/**', route => route.fulfill({ body: 'Simulated Chromium session' }));
    await launch(page, 'embedded-browser');
    const start = page.getByRole('button', { name: 'Start Browser', exact: true }).first();
    const stop = page.getByRole('button', { name: 'Stop Browser', exact: true });
    const clipboard = page.getByRole('button', { name: 'Clipboard', exact: true });
    const toggle = page.getByRole('switch', { name: 'Embedded Browser', exact: true });
    const permission = page.getByRole('checkbox', { name: 'Send text to browser pod', exact: true });
    await start.click();
    await clipboard.click();
    const text = page.getByPlaceholder('Paste here…');
    await text.fill('unsent');
    await settings(page);
    await toggle.focus();
    await page.keyboard.press('Space');
    await confirmDisable(page);
    const failure = page.getByRole('alert').filter({ hasText: /Stop the browser/ });
    await expect(failure).toBeInViewport();
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeFocused();
    await permission.click();
    await expect(failure).toHaveCount(0);
    await expect(text).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(clipboard).toHaveCount(0);
    await expect(stop).toBeVisible();
    await settings(page);
    await permission.click();
    await page.keyboard.press('Escape');
    await clipboard.click();
    await expect(text).toHaveValue('');
    await stop.click();
    await expect(page.getByText('Could not remove the browser pod')).toBeVisible();
    await page.getByRole('button', { name: 'Retry Stop' }).click();
    await expect(start).toBeVisible();
    await settings(page);
    await toggle.click();
    await confirmDisable(page);
    await expect(toggle).not.toBeChecked();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('kubikles_active_view'))).toBe('pods');
    await toggle.click();
    await page.keyboard.press('Escape');
    await page.getByText('Diagnostics', { exact: true }).click();
    await page.getByText('Embedded Browser', { exact: true }).click();
    await expect(start).toBeVisible();
    await expect(stop).toHaveCount(0);
});

test('disabling all seven tools hides Diagnostics and re-enabling one restores its page', async ({ page }) => {
    await launch(page, 'pods');
    const group = page.getByText('Diagnostics', { exact: true });
    await expect(group).toHaveCount(1);
    await settings(page);
    for (const name of ['Flow Timeline', 'Multi-Pod Logs', 'Resource Diff', 'RBAC Checker', 'Issue Detector', 'Scratch Pad', 'Embedded Browser']) {
        const toggle = page.getByRole('switch', { name, exact: true });
        await toggle.click();
        await confirmDisable(page);
        await expect(toggle).not.toBeChecked();
    }
    await expect(group).toHaveCount(0);
    await page.getByRole('switch', { name: 'Resource Diff', exact: true }).click();
    await page.keyboard.press('Escape');
    await group.click();
    await expect(page.getByText('Issue Detector', { exact: true })).toHaveCount(0);
    await page.getByText('Resource Diff', { exact: true }).click();
    await expect(page.getByText('Select two resources to compare')).toBeVisible();
});

test('Resource Diff removes pod actions and forgets the source on disable, then compares a fresh pair', async ({ page }) => {
    await launch(page, 'pods');
    const first = page.getByRole('button', { name: 'Actions for example-pod' });
    const second = page.getByRole('button', { name: 'Actions for second-pod' });
    const setSource = page.getByRole('button', { name: 'Set as comparison source' });
    const toggle = page.getByRole('switch', { name: 'Resource Diff', exact: true });
    await first.click();
    await setSource.click();
    await settings(page);
    await toggle.click();
    await confirmDisable(page);
    await page.keyboard.press('Escape');
    await second.click();
    await expect(page.getByRole('button', { name: 'View Logs', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /compar/i })).toHaveCount(0);
    await second.click();

    await settings(page);
    await toggle.click();
    await page.keyboard.press('Escape');
    await first.click();
    await setSource.click();
    await second.click();
    await page.getByRole('button', { name: /Compare with.*example-pod/ }).click();
    await expect(page.getByText('Resources are identical')).toBeVisible();
});

test('Metrics keeps live data while a tenant is tested, selected for history and cleared', async ({ page }) => {
    await launch(page, 'metrics-settings');
    const choices = page.getByRole('region', { name: 'Current selections' });
    await expect(choices).toContainText('Kubernetes Metrics API');
    await expect(choices).toContainText('ops/prometheus:9090');
    await expect(page.getByText('Tenant required')).toHaveCount(0);
    await page.getByRole('button', { name: 'Enable VictoriaMetrics discovery' }).click();
    const service = page.getByRole('article', { name: 'ops/vmselect-demo', exact: true });
    await expect(service).toContainText('Tenant required');
    await service.getByRole('button', { name: 'Enter tenant' }).click();
    const form = page.locator('.metric-manual');
    const testButton = form.getByRole('button', { name: 'Test', exact: true });
    await expect(testButton).toBeDisabled();
    await form.getByLabel('Tenant account ID').fill('0');
    await expect(form).toContainText('/select/0/prometheus/api/v1/query_range');
    expect(await page.evaluate(() => (window as any).metricCalls.tests)).toHaveLength(0);
    await testButton.click();
    await expect(form).toContainText('Range verified');
    await form.getByLabel('Use vmselect-demo for').selectOption('history');
    await form.getByRole('button', { name: 'Use for this context' }).click();
    await expect(choices).toContainText('ops/vmselect-demo:8481 · tenant 0');
    await expect(choices).toContainText('Kubernetes Metrics API');
    await choices.getByRole('button', { name: 'Use Auto for History' }).click();
    await expect(choices).toContainText('ops/prometheus:9090');
    expect(await page.evaluate(() => (window as any).metricCalls.selections)).toEqual(['verified', '']);
});

test('Metrics accepts a manual Service without discovery and invalidates a test when the Service changes', async ({ page }) => {
    await launch(page, 'metrics-settings');
    await page.getByRole('button', { name: 'Enter Service manually' }).click();
    const form = page.locator('.metric-manual');
    await form.getByLabel('Provider').selectOption('vmsingle');
    await form.getByLabel('Namespace').fill('observability');
    await form.getByLabel('Service', { exact: true }).fill('vm-read');
    await expect(form.getByLabel('Port', { exact: true })).toHaveValue('8428');
    await form.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(form).toContainText('Range verified');
    await form.getByLabel('Service', { exact: true }).fill('vm-other');
    await expect(form.getByRole('button', { name: 'Use for this context' })).toHaveCount(0);
    await page.setViewportSize({ width: 790, height: 680 });
    expect(await page.locator('.metric-settings').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await form.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Rescan' }).click();
    await expect(page.getByRole('region', { name: 'Current selections' })).toContainText('ops/prometheus:9090');
    await page.getByRole('button', { name: 'Manage plugins' }).click();
    await expect(page.getByRole('switch', { name: 'VictoriaMetrics' })).toBeVisible();
});

test('traces a task to its provider and cancels a live disable without losing a pin', async ({ page }) => {
    await launch(page, 'helmreleases');
    await page.getByText('test-release', { exact: true }).first().click();
    const tab = page.getByRole('tab', { name: /test-release/ });
    await tab.click({ button: 'right' });
    await page.getByText('Pin Tab', { exact: true }).click();
    await settings(page);
    const panel = page.getByRole('region', { name: 'Plugins', exact: true });
    const query = panel.getByRole('searchbox', { name: 'Find plugins' });
    await query.fill('chart sources releases.write');
    await expect(panel.getByRole('switch')).toHaveCount(1);
    const helm = panel.getByRole('switch', { name: 'Helm', exact: true });
    await helm.click();
    const review = page.getByRole('dialog', { name: 'Disable Helm?' });
    await expect(review).toContainText('pinned Helm tabs');
    await page.keyboard.press('Escape');
    await expect(helm).toBeFocused();
    await expect(helm).toBeChecked();
    await expect(tab).toHaveCount(1);
    await query.press('Escape');
    await expect(query).toHaveValue('');
    await panel.getByLabel('Plugin status').selectOption('Inactive');
    await expect(panel.getByRole('switch')).toHaveCount(1);
    await expect(panel.getByRole('switch', { name: 'AI Assistant' })).toBeVisible();
    await panel.getByRole('button', { name: 'Clear filters' }).click();
    await query.fill('ownership');
    await expect(panel.getByRole('article').first()).toBeVisible();
    await panel.getByLabel('Plugin source').selectOption('Bundled');
    await expect(panel.getByRole('article')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Clear filters' }).click();
    await expect(panel.getByRole('switch')).toHaveCount(15);
});

test('previews the entire plugin folder, preserves focus on Back and rejects a stale rescan', async ({ page }) => {
    const { panel } = await localManager(page);
    const preview = panel.getByRole('button', { name: 'Preview rescan' });
    const scan = panel.getByRole('region', { name: 'Review folder rescan' });
    await page.evaluate(() => {
        const app = (window as any).kubikles.app;
        const plugin = (name: string, digit: string, active: boolean) => ({
            id: 'local:' + name, name, active, enabled: active, permissions: { 'storage.draft': active },
            local: { file: name + '.json', id: name, kind: 'text-editor', revision: digit.repeat(64) },
        });
        let attempt = 0;
        (window as any).appliedScans = [];
        app.PreviewLocalPluginRescan = () => ({
            fingerprint: String(++attempt), folder: '/example/Kubikles/plugins', problems: ['unreadable.wasm'],
            before: [plugin('disappeared', '1', true), plugin('notes', '2', true)],
            after: [plugin('new-tool', '3', false), plugin('notes', '4', false)],
        });
        app.ApplyLocalPluginRescan = (fingerprint: string) => {
            (window as any).appliedScans.push(fingerprint);
            if (fingerprint !== '3') throw new Error('The folder changed. Preview the rescan again.');
            return app.GetPlugins();
        };
    });
    await expect(panel.getByText('/example/Kubikles/plugins')).toBeVisible();
    await preview.click();
    await expect(scan).toContainText('3 changed');
    await expect(scan).toContainText('Temporary text is discarded');
    await expect(scan).toContainText('Save drafts off');
    await expect(scan).toContainText('222222222222 → 444444444444');
    for (const action of ['Added', 'Changed', 'Removed']) await expect(scan.getByText(action, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toBeFocused();
    expect(await page.evaluate(() => (window as any).appliedScans)).toEqual([]);
    await preview.click();
    const apply = scan.getByRole('button', { name: 'Apply rescan' });
    await apply.click();
    await expect(scan.getByRole('alert')).toContainText('Preview the rescan again');
    await expect(apply).toBeDisabled();
    await scan.getByRole('button', { name: 'Preview again' }).click();
    await apply.click();
    await expect(panel.getByText('Plugins folder rescanned.')).toBeVisible();
    expect(await page.evaluate(() => (window as any).appliedScans)).toEqual(['2', '3']);
});
