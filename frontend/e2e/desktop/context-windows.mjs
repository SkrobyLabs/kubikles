// Run with node e2e/desktop/context-windows.mjs on macOS. Both windows use
// the disposable home and the offline + simulated contexts in native.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { desktop } from './native.mjs';

// Serve the second context from loopback. Its node is delivered by a watch
// after the initial list, so both windows must route reads AND live events.
let unavailable = false;
const fixture = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');
    if (unavailable) {
        res.writeHead(503).end(JSON.stringify({ kind: 'Status', apiVersion: 'v1', status: 'Failure', code: 503,
            reason: 'ServiceUnavailable', message: 'Fixture is unavailable' }));
        return;
    }
    const kind = { '/api/v1/namespaces': 'Namespace', '/api/v1/nodes': 'Node' }[url.pathname];
    if (!kind) { res.writeHead(404).end('{}'); return; }
    if (url.searchParams.get('watch') === 'true') {
        res.flushHeaders();
        if (kind === 'Node') res.write(JSON.stringify({
            type: 'ADDED', object: { apiVersion: 'v1', kind, metadata: { name: 'fixture-node', uid: 'fixture-node', resourceVersion: '2' } },
        }) + '\n');
        return;
    }
    const items = kind === 'Node' ? [] : [{ metadata: { name: 'default', uid: 'default' } }];
    res.end(JSON.stringify({ apiVersion: 'v1', kind: kind + 'List', metadata: { resourceVersion: '1' }, items }));
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const options = { built: process.argv.includes('--built'), offscreen: process.argv.includes('--offscreen'), fixturePort: fixture.address().port };
try {
    await desktop(options, testWindows);
} finally {
    fixture.closeAllConnections();
    fixture.close();
}

// Use disposable TLS files and an ephemeral loopback port. Never touch the
// desktop's trust store or expose the test listener to the local network.
async function companionConfig(home) {
    const certificatePath = join(home, 'test.pem');
    const privateKeyPath = join(home, 'test.key');
    const config = join(home, 'test.cnf');
    writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\n');
    execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
        '-config', config, '-subj', '/CN=127.0.0.1', '-keyout', privateKeyPath, '-out', certificatePath], { stdio: 'pipe' });
    const port = createServer();
    await new Promise(resolve => port.listen(0, '127.0.0.1', resolve));
    const bindAddress = '127.0.0.1:' + port.address().port;
    await new Promise(resolve => port.close(resolve));
    return { certificatePath, privateKeyPath, bindAddress, advertisedOrigin: 'https://' + bindAddress };
}

async function testWindows({ home, evaluate, until, click }) {
    const other = body => evaluate(body, 8000, 'secondary');
    const waitOther = expression => until(expression, 18000, 'secondary');
    const tabCount = 'document.querySelectorAll(".context-tab").length';
    const current = '(await window.kubikles.app.GetCurrentContext())';
    const redock = 'document.querySelector(".strip-redock")';
    const rows = 'document.querySelector(".resource-body tr[data-index] td[data-field=name]")';
    const remembered = 'JSON.stringify(["kubikles_last_context", "kubikles_active_view", "kubikles.workspace.contextTabs", "kubikles.workspace.pins"].map(k => localStorage.getItem(k)))';
    const mainState = await evaluate('return ' + remembered);
    const mainToken = await evaluate('return (await window.kubikles.app.GetBulkInfo()).token');
    assert.ok(await evaluate('return (await window.kubikles.app.GetPlugins()).some(p => p.id === "companion" && p.active)'));
    const config = await companionConfig(home);
    await evaluate(`await window.kubikles.app.EnableCompanion(${JSON.stringify(config)})`);
    const status = () => evaluate('return await window.kubikles.app.GetCompanionStatus()');
    const companion = await status();
    assert.equal(companion.enabled, true);
    assert.equal(companion.desktopContext, 'debug-cluster');
    assert.equal(companion.bindAddress, config.bindAddress);

    await click('document.querySelector(\'.workspace-sidebar [aria-haspopup="listbox"]\')');
    await click('document.querySelector(\'[role="option"] [title="Open in new window"]\')');
    await waitOther(`${redock} && ${current} === "offline"`);
    await waitOther(`${rows}?.textContent.includes("fixture-node")`);
    assert.equal(await other('return document.querySelector(".context-tab").textContent'), 'offline');
    assert.equal(await other('return (await window.kubikles.app.GetPlugins()).some(p => p.id === "companion")'), false);
    assert.notEqual(await other('return (await window.kubikles.app.GetBulkInfo()).token'), mainToken);
    assert.equal(await evaluate('return ' + remembered), mainState);
    assert.equal(await evaluate('return ' + current), 'debug-cluster');
    assert.deepEqual(await status(), companion);
    assert.equal(await evaluate('return ' + tabCount), 1);
    assert.ok(await evaluate(`return ${rows}?.textContent.includes("debug-node-")`));
    // The other window should pick up settings edits without rewriting them.
    const compact = 'document.querySelector(".resource-body")?.dataset.compact === "true"';
    assert.ok(await other('return ' + compact));
    const settings = await evaluate('return localStorage.getItem("kubikles_settings")');
    await evaluate('localStorage.setItem("kubikles_settings", JSON.stringify({ ui: { compactRows: false } }))');
    await waitOther(`${rows} && !(${compact})`);
    await evaluate(settings === null ? 'localStorage.removeItem("kubikles_settings")'
        : `localStorage.setItem("kubikles_settings", ${JSON.stringify(settings)})`);
    await waitOther(compact);

    // Selecting it again should leave just one window and keep both views.
    await click('document.querySelector(\'.workspace-sidebar [aria-haspopup="listbox"]\')');
    await click('document.querySelector(\'[role="option"] [title="Focus window"]\')');
    await waitOther(`${rows}?.textContent.includes("fixture-node")`);
    assert.equal((await evaluate('return await window.kubikles.windows.List()')).length, 1);
    await other('setTimeout(() => window.kubikles.runtime.Window.Close(), 20)');
    await until(`${tabCount} === 2 && ${current} === "debug-cluster"`);

    // Detach the active tab. The main window moves to the other workspace.
    await click('document.querySelector(\'[aria-label="Move debug-cluster to a new window"]\')');
    await until(`${tabCount} === 1 && ${current} === "offline"`);
    await waitOther(`${redock} && ${current} === "debug-cluster" && ${rows}?.textContent.includes("debug-node-")`);
    await until(`${rows}?.textContent.includes("fixture-node")`);
    assert.deepEqual(await status(), { ...companion, desktopContext: 'offline' });
    await other('await window.kubikles.runtime.Window.SetSize(650, 720)');
    await waitOther(`innerWidth < 750 && ${redock}?.offsetWidth > 0 && document.querySelector(".context-strip .nav-toggle")`);
    assert.ok(await other(`
        const button = ${redock};
        const rect = button.getBoundingClientRect();
        return rect.left > 0 && rect.right <= innerWidth &&
            button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    `));
    await other('document.querySelector(".context-strip .nav-toggle").click()');
    await waitOther('document.querySelector(".workspace-sidebar .nav-toggle")?.getAttribute("aria-expanded") === "true"');
    await other('[...document.querySelectorAll(".workspace-sidebar nav button")].find(el => el.textContent === "Pods").click()');
    await waitOther('document.querySelector(".context-tab")?.title.endsWith("Pods")');
    const namespacePicker = 'document.querySelector(".resource-namespace [aria-haspopup=listbox]")';
    const option = '[...document.querySelectorAll(\'[role="option"]\')].find(el => el.textContent.includes("debug-ns-1"))';
    const scoped = 'document.querySelector(".context-scope")?.title === "debug-ns-1"';
    await waitOther(namespacePicker);
    await other(`${namespacePicker}.click()`);
    await waitOther(option);
    await other(`${option}.click()`);
    await waitOther(scoped);
    assert.equal(await evaluate('return localStorage.getItem("kubikles_active_view")'), 'nodes');
    await other(`setTimeout(() => ${redock}.click(), 20)`);
    await until(`${tabCount} === 2 && ${current} === "debug-cluster" && document.querySelector('.context-tab[aria-selected=true]')?.title.endsWith("Pods")`);
    await until(`${scoped} && ${rows} && !${rows}.textContent.includes("debug-node-")`);
    assert.deepEqual(await evaluate('return await window.kubikles.windows.List()'), []);
    assert.deepEqual(await status(), companion);
    // A disconnected background tab must not take the main window offline
    // or offer a switch in the dedicated window. Reconnect and redock it
    // through Manage contexts in the main window.
    unavailable = true;
    await click('document.querySelector(\'[aria-label="Move offline to a new window"]\')');
    const retry = '[...document.querySelectorAll("button")].find(el => el.textContent.includes("Retry Connection"))';
    await waitOther(`${redock} && ${retry}`);
    assert.equal(await other('return document.body.innerText.includes("Switch context")'), false);
    assert.equal(await evaluate('return ' + current), 'debug-cluster');
    assert.deepEqual(await status(), companion);
    unavailable = false;
    await other(`${retry}.click()`);
    await waitOther(`${redock} && ${rows}?.textContent.includes("fixture-node")`);
    assert.equal(await evaluate('return ' + current), 'debug-cluster');
    await click('document.querySelector(\'.workspace-sidebar [title="Manage contexts"]\')');
    await click('document.querySelector(\'.context-open-tabs [aria-label="Redock offline in the main window"]\')');
    await until(`${tabCount} === 2 && ${current} === "offline" && ${rows}?.textContent.includes("fixture-node")`);
    assert.deepEqual(await evaluate('return await window.kubikles.windows.List()'), []);
    assert.deepEqual(await status(), { ...companion, desktopContext: 'offline' });
    assert.ok(await evaluate('return !!(await window.kubikles.app.CreateCompanionInvitation()).id'));
    await evaluate('await window.kubikles.app.DisableCompanion()');
    console.log('Context window open, close, active undock, client isolation, redock and single Companion listener passed');
}
