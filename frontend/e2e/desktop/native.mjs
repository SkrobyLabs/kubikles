// Real macOS Wails window. The Go hook and fake client only exist in tagged test builds.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

function prepare(home, fixturePort = 1) {
    const bundle = join(home, 'Kubikles UI Test.app');
    const contents = join(bundle, 'Contents');
    const bin = join(contents, 'MacOS', 'KubiklesUITest');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    // A unique bundle identifier separates WKWebsiteDataStore from the installed app.
    writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.kubikles.test.${randomBytes(10).toString('hex')}</string>
<key>CFBundleExecutable</key><string>KubiklesUITest</string>
<key>CFBundleName</key><string>Kubikles UI Test</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`);
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    const commit = git('rev-parse', 'HEAD');
    const modified = !!git('status', '--porcelain');
    const ldflags = `-s -w -X kubikles/internal/app.GitCommit=${commit} -X kubikles/internal/app.GitDirty=${modified}`;
    execFileSync('go', ['build', '-tags', 'production helm e2e debugcluster', '-ldflags', ldflags, '-o', bin, '.'], {
        cwd: root, stdio: 'inherit',
        env: {
            ...process.env, MACOSX_DEPLOYMENT_TARGET: '12.0',
            CGO_CFLAGS: '-mmacosx-version-min=12.0', CGO_LDFLAGS: '-mmacosx-version-min=12.0',
        },
    });
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', bundle]);
    mkdirSync(join(home, '.kube'));
    // client-go requires a valid file before it can switch to the in-memory context.
    writeFileSync(join(home, '.kube', 'config'), JSON.stringify({
        kind: 'Config', apiVersion: 'v1',
        clusters: [{ name: 'offline', cluster: { server: `http://127.0.0.1:${fixturePort}` } }],
        contexts: [{ name: 'offline', context: { cluster: 'offline', user: 'tester' } }],
        users: [{ name: 'tester', user: {} }], 'current-context': 'offline',
    }));
    return bin;
}

export async function desktop({ offscreen, built, fixturePort }, run) {
    assert.equal(process.platform, 'darwin', 'Native snapshots currently require macOS');
    if (!built) execFileSync('make', ['frontend-build'], { cwd: root, stdio: 'inherit' });
    const home = mkdtempSync(join(tmpdir(), 'kubikles-ui-'));
    const token = randomBytes(32).toString('hex');
    let child, endpoint, exited, frames, logs = '';
    const stop = () => child?.kill();
    const post = async (path, body, timeout = 12000) => {
        const res = await fetch(endpoint + path, {
            method: 'POST', headers: { 'X-E2E-Token': token }, body, redirect: 'error',
            signal: AbortSignal.timeout(timeout),
        });
        if (!res.ok) throw Error(`${path} failed (${res.status}) ${await res.text()}`);
        return res.json();
    };
    const evaluate = async (body, timeout = 8000, target = 'main') => {
        const result = await post(`/eval?timeoutMs=${timeout}&window=${target}`, body, timeout + 1000);
        if (!result.ok) throw Error(`${result.error}\n${body.slice(0, 240)}`);
        return result.value;
    };
    let virtualFrames = '';
    const until = async (expression, timeout = 12000, target = 'main') => {
        const deadline = Date.now() + timeout;
        let last;
        let checkedVisibility = false;
        do {
            if (child.exitCode !== null || child.signalCode) throw Error('The test window closed early');
            try {
                const frame = offscreen && target === 'secondary'
                    ? `if (!window.testFrame) { ${virtualFrames} } window.testFrame();` : '';
                const value = await evaluate(`${frame} return Boolean(${expression})`, 1000, target);
                if (value) return value;
                if (!offscreen && !checkedVisibility && deadline - Date.now() < timeout - 1500) {
                    // An occluded WKWebView pauses requestAnimationFrame and virtual rows.
                    await evaluate('if (document.hidden) await window.kubikles.runtime.Window.Show()', 8000, target);
                    checkedVisibility = true;
                }
            } catch (err) { last = err; } // WebKit can still be starting or reloading.
            await wait(100);
        } while (Date.now() < deadline);
        const state = await evaluate('return [document.visibilityState, document.querySelector("h1")?.textContent, document.querySelectorAll("tr[data-index]").length]', 500, target).catch(() => []);
        throw Error(`Timed out waiting for ${expression} (window, page, rows: ${state}) ${last ?? ''}`);
    };
    const trusted = { click: 0, hover: 0 };
    const pointer = async (op, expression) => {
        await until(expression);
        const [x, y] = await evaluate(`
            const el = (${expression});
            if (!el) throw Error('Missing pointer target');
            el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            await new Promise(requestAnimationFrame);
            const r = el.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (!el.contains(document.elementFromPoint(x, y))) throw Error('Pointer target is obscured');
            if (!${offscreen}) {
                // Receiving an AppKit event at the window does not guarantee
                // delivery to the intended DOM element in the WebKit process.
                const type = '${op === 'click' ? 'click' : 'mousemove'}';
                window.testPointerReceived = false;
                const receive = event => {
                    if (!event.isTrusted || !event.composedPath().includes(el)) return;
                    if (Math.abs(event.clientX - x) > 2 || Math.abs(event.clientY - y) > 2) return;
                    window.testPointerReceived = true;
                    window.removeEventListener(type, receive, true);
                };
                window.addEventListener(type, receive, true);
            }
            return [x, y];
        `);
        if (offscreen) {
            await evaluate(`
                const target = document.elementFromPoint(${x}, ${y});
                const init = { bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y} };
                const last = window.testPointerTarget;
                if (last !== target) {
                    // Pair enter and leave. A hidden list can stay mounted while
                    // its tooltip is rendered in a portal above the inspector.
                    const previous = last?.isConnected ? last : null;
                    previous?.dispatchEvent(new MouseEvent('mouseout', { ...init, relatedTarget: target }));
                    target.dispatchEvent(new MouseEvent('mouseover', { ...init, relatedTarget: previous }));
                    window.testPointerTarget = target;
                }
                target.dispatchEvent(new MouseEvent('mousemove', init));
                if ('${op}' === 'click') {
                    target.dispatchEvent(new PointerEvent('pointerdown', init));
                    target.dispatchEvent(new MouseEvent('mousedown', init));
                    target.dispatchEvent(new PointerEvent('pointerup', init));
                    target.dispatchEvent(new MouseEvent('mouseup', init));
                    target.dispatchEvent(new MouseEvent('click', init));
                }
            `);
        } else {
            await post(`/window?op=${op}&x=${x}&y=${y}`);
            await until('window.testPointerReceived', 4000).catch(cause => {
                throw new Error(`No trusted ${op} on ${expression} at (${x}, ${y})`, { cause });
            });
            trusted[op]++;
        }
    };
    const snapshot = async (file) => {
        const { png, ...frame } = await post('/window?op=snapshot');
        const bytes = Buffer.from(png, 'base64');
        assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
        writeFileSync(file, bytes);
        return offscreen ? frame : { ...frame, trusted: { ...trusted } };
    };
    try {
        const executable = prepare(home, fixturePort);
        child = spawn(executable, [], {
            cwd: home, stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8',
                HOME: home, CFFIXED_USER_HOME: home, KUBECONFIG: join(home, '.kube', 'config'),
                KUBIKLES_DEBUG_METRICS: '1', KUBIKLES_E2E_PORT: '0', KUBIKLES_E2E_TOKEN: token,
            },
        });
        process.on('exit', stop);
        exited = new Promise(resolve => child.once('close', resolve));
        child.on('error', error => { logs += error.message; });
        child.stdout.resume();
        child.stderr.setEncoding('utf8').on('data', chunk => {
            logs = (logs + chunk).slice(-16000);
            const match = logs.match(/e2e hook listening on 127\.0\.0\.1:(\d+)/);
            if (match) endpoint = `http://127.0.0.1:${match[1]}`;
        });
        const startup = Date.now();
        while (!endpoint && Date.now() - startup < 30000 && child.exitCode === null && !child.signalCode) await wait(50);
        assert.ok(endpoint, 'Missing desktop test hook');
        await until('window.kubikles?.app && window.kubikles.runtime && document.querySelector(".kubikles-workspace") && localStorage.getItem("kubikles_active_view")');
        // Changing origins would give an existing installation a new localStorage.
        assert.equal(await evaluate('return location.origin'), 'wails://wails');
        assert.equal(await evaluate('return typeof window.kubikles.clipboard.SetText'), 'function');
        assert.deepEqual(await evaluate(`
            const { Events } = window.kubikles.runtime;
            const received = new Promise(resolve => Events.Once('kubikles:e2e', event => resolve(event.data)));
            await Events.Emit('kubikles:e2e', [['first', 'second']]);
            return await received;
        `), [['first', 'second']]);
        // Exercise the WebView-to-Go drop handler before opening any file browser.
        // No real files are needed and the test never starts a transfer.
        assert.deepEqual(await evaluate(`
            const { Events, Window } = window.kubikles.runtime;
            const target = document.elementFromPoint(120, 100);
            target.setAttribute('data-file-drop-target', '');
            try {
                const received = new Promise(resolve => Events.Once('kubikles:files-dropped', event => resolve(event.data)));
                Window.HandlePlatformFileDrop(['one.txt', 'two.txt'], 120, 100);
                return await received;
            } finally {
                target.removeAttribute('data-file-drop-target');
            }
        `), [120, 100, ['one.txt', 'two.txt']]);
        assert.equal(await evaluate('return await window.kubikles.app.IsDebugClusterEnabled()'), true);
        assert.equal(await evaluate(`
            const info = await window.kubikles.app.GetBulkInfo();
            const res = await fetch(info.base + '/probe/ping', {
                headers: { 'X-Kubikles': '1', 'X-Kubikles-Token': info.token },
            });
            return res.ok && (await res.json()).ok;
        `), true);
        assert.deepEqual((await evaluate('return await window.kubikles.app.ListContexts()')).sort(), ['debug-cluster', 'offline']);
        if (offscreen) {
            // WKWebView suspends animation frames while occluded. Drive only this
            // disposable test page's clock and visibility to exercise virtual lists.
            // Ordering the only window out can trigger AppKit termination.
            await evaluate('await window.kubikles.runtime.Application.Hide()');
            virtualFrames = `
                const style = document.createElement('style');
                style.textContent = '*,::before,::after {transition: none !important}';
                document.head.append(style);
                const callbacks = new Map();
                let next = 0;
                window.requestAnimationFrame = callback => { callbacks.set(++next, callback); return next; };
                window.cancelAnimationFrame = id => callbacks.delete(id);
                window.testFrame = () => {
                    const pending = [...callbacks.values()];
                    callbacks.clear();
                    for (const callback of pending) callback(performance.now());
                };
                Object.defineProperties(document, { hidden: { value: false }, visibilityState: { value: 'visible' } });
                document.dispatchEvent(new Event('visibilitychange'));
            `;
            await evaluate(virtualFrames);
            let busy = false;
            frames = setInterval(async () => {
                if (busy) return;
                busy = true;
                try { await evaluate('window.testFrame()'); }
                catch (err) { console.error(err); clearInterval(frames); }
                finally { busy = false; }
            }, 40);
        }
        await evaluate('await window.kubikles.runtime.Window.UnMaximise()');
        await wait(450); // AppKit animates unmaximising.
        await evaluate('await window.kubikles.runtime.Window.SetSize(1140, 720); await window.kubikles.runtime.Window.Center()');
        if (!offscreen) await evaluate('await window.kubikles.runtime.Window.Show()');
        await until('document.visibilityState === "visible" && document.querySelector(\'.workspace-sidebar [aria-haspopup="listbox"]\')?.textContent.includes("offline")');
        await pointer('click', `[...document.querySelectorAll('.workspace-sidebar nav button')].find(el => el.textContent === 'Nodes')`);
        await pointer('click', `document.querySelector('.workspace-sidebar [aria-haspopup="listbox"]')`);
        await pointer('click', `[...document.querySelectorAll('.workspace-sidebar [role=option]')].find(el => el.innerText.trim() === 'debug-cluster')`);
        await until('(await window.kubikles.app.GetCurrentContext()) === "debug-cluster"');
        await until('document.querySelector(".resource-body tr[data-index] td[data-field=name]")?.textContent.includes("debug-node-")', 20000);
        await run({ home, evaluate, until, snapshot, click: expr => pointer('click', expr), hover: expr => pointer('hover', expr) });
    } catch (err) {
        console.error(logs.slice(-1500));
        throw err;
    } finally {
        clearInterval(frames);
        if (child) {
            if (endpoint && child.exitCode === null && !child.signalCode) {
                await evaluate('setTimeout(() => window.kubikles.runtime.Application.Quit(), 20)', 500).catch(() => {});
                await Promise.race([exited, wait(1500, undefined, { ref: false })]);
            }
            stop();
            await Promise.race([exited, wait(1500, undefined, { ref: false })]);
            if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
            await exited;
            process.off('exit', stop);
        }
        rmSync(home, { recursive: true, force: true });
    }
}
