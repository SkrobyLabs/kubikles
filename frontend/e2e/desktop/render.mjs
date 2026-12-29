// Exercise the packaged UI and the real Wails bridge on a disposable debug cluster.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { desktop } from './native.mjs';
import { checkRowEdges } from './paint.mjs';

const { values } = parseArgs({ options: {
    offscreen: { type: 'boolean', default: false },
    built: { type: 'boolean', default: false },
    output: { type: 'string', default: 'node_modules/.cache/desktop-render' },
} });
const dir = resolve(values.output);
mkdirSync(dir, { recursive: true });
const shots = [];

// Runs in WKWebView. Hit-test inset corners as well as bounds. A popup can fit
// the window and still be clipped by a scroll container or a modal's top layer.
function inspect(selectors) {
    const issues = [];
    const bounds = {};
    for (const selector of selectors) {
        const element = [...document.querySelectorAll(selector)].find(el => el.offsetWidth);
        if (!element) { issues.push(`Missing ${selector}`); continue; }
        const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
        bounds[selector] = { x, y, width, height };
        if (x < -1 || y < -1 || right > innerWidth + 1 || bottom > innerHeight + 1 || height < 1)
            issues.push(`${selector} outside the window`);
        const style = getComputedStyle(element);
        if (element.scrollWidth - element.clientWidth > 2 && !/scroll|auto/.test(style.overflowX))
            issues.push(`${selector} overflows by ${element.scrollWidth - element.clientWidth}px`);
        if (style.pointerEvents === 'none') continue;
        const dx = Math.min(12, width / 2), dy = Math.min(12, height / 2);
        for (const [left, top] of [[x + dx, y + dy], [right - dx, bottom - dy], [x + dx, bottom - dy], [right - dx, y + dy]]) {
            const hit = document.elementFromPoint(left, top);
            if (!element.contains(hit)) issues.push(`${selector} obscured by ${hit?.tagName}.${hit?.className}`);
        }
    }
    return { bounds, issues, theme: document.documentElement.dataset.themeType, zoom: Number(document.body.style.zoom) || 1 };
}

async function exercise({ evaluate, until, click, hover, snapshot }) {
    await evaluate(`
        await document.fonts.ready;
        window.q = s => document.querySelector(s);
        window.button = (label, s = 'button') => [...document.querySelectorAll(s)].find(el =>
            el.offsetWidth && [el.getAttribute('aria-label'), el.title, el.innerText.trim()].includes(label));
        window.renderErrors = [];
        addEventListener('error', event => renderErrors.push(event.message));
        addEventListener('unhandledrejection', event => renderErrors.push(String(event.reason)));
    `);
    const press = (label, selector = 'button') => click(`button(${JSON.stringify(label)}, ${JSON.stringify(selector)})`);
    const check = async (expr, reason) => assert.ok(await evaluate(`return Boolean(${expr})`), reason);
    const resize = async (w, h, zoom = 1) => {
        await evaluate(`
            await window.kubikles.runtime.Window.SetSize(${w}, ${h});
            await window.kubikles.runtime.Window.Center();
            window.dispatchEvent(new CustomEvent('zoom:apply', { detail: ${zoom} }));
        `);
        await until(`Math.abs(innerWidth - ${w}) < 2 && Math.abs(innerHeight - ${h}) < 2 &&
            (Number(document.body.style.zoom) || 1) === ${zoom}`);
        await wait(values.offscreen ? 120 : 300); // AppKit resizing and the visible sidebar transition.
    };
    const theme = async type => {
        await evaluate(`await window.kubikles.app.SetTheme('default-${type}')`);
        await until(`document.documentElement.dataset.themeType === '${type}'`);
    };
    const capture = async (name, ...selectors) => {
        if (!values.offscreen) await until('document.visibilityState === "visible"');
        await wait(170);
        const geometry = await evaluate(`return (${inspect})(${JSON.stringify(selectors)})`);
        const frame = await snapshot(join(dir, name + '.png'));
        shots.push({ name, ...frame, ...geometry });
        console.log(`${name}  ${frame.width} × ${frame.height}  ${geometry.zoom * 100}%  ${geometry.theme}`);
        assert.deepEqual(geometry.issues, [], `${name}  ${JSON.stringify(geometry.bounds)}`);
        assert.deepEqual(await evaluate('return renderErrors'), []);
        return shots.at(-1);
    };
    const dismiss = async selector => {
        await click('q("h1")');
        await until(`!q(${JSON.stringify(selector)})`);
    };

    await theme('light');
    await until('q(".resource-meter[data-kind=cpu]") && q(".resource-meter[data-kind=memory]")');
    const list = ['.nav-toggle', '.resource-query', '[title="Search syntax help"]', '.resource-views'];
    const nodeList = async name => {
        const shot = await capture(name, ...list);
        assert.equal(shot.buttons.length, 3, 'Missing AppKit button geometry');
        const last = shot.buttons.at(-1);
        const toggle = shot.bounds['.nav-toggle'];
        assert.ok(toggle.x >= last.x + last.width + 6, 'Menu is too close to the window controls');
        if (shot.zoom <= 1) assert.ok(Math.abs(toggle.y + toggle.height / 2 - last.y - last.height / 2) < 2);
    };
    // This test build ships Helm. A partial startup snapshot silently removes
    // the entire section for the lifetime of the application.
    await check(`button('Releases', '.workspace-sidebar nav button')`, 'Missing startup plugin in navigation');
    await nodeList('nodes');
    await checkRowEdges(join(dir, 'nodes.png'), shots.at(-1), evaluate);
    await check(`getComputedStyle(q('.resource-body table')).borderCollapse === 'separate' &&
        [...q('tr[data-index]').cells].every(cell => getComputedStyle(cell).borderBottomStyle === 'solid')`,
        'Sticky and scrolling columns must both draw separators');
    for (const kind of ['cpu', 'memory']) {
        await hover(`q(".resource-meter[data-kind=${kind}]")`);
        await until(`q(".resource-meter-tooltip[data-kind=${kind}]")`);
        await capture(kind, '.resource-meter-tooltip');
        await check('document.querySelectorAll(".resource-meter-tooltip").length === 1', 'Overlapping meter tooltips');
    }
    await click('q("td[data-field=name]")');
    await until('button("Back to Nodes") && !q(".resource-meter-tooltip")');
    await capture('node-details', '.inspection-tab');
    await press('Back to Nodes');
    await until('q(".resource-query")?.offsetWidth');

    await press('Topology view');
    await until('q("[data-pod-uid]")');
    await wait(500); // React Flow fits the initial viewport.
    await hover('q("[data-pod-uid]")');
    await until('q("#topology-pod-tip")?.offsetWidth');
    await capture('topology', '#topology-pod-tip');
    await press('List view');
    for (const [w, h, zoom] of [[1040, 640, 0.8], [920, 610, 1.25], [1010, 620, 2]]) {
        await resize(w, h, zoom);
        await nodeList('nodes-' + zoom);
        if (zoom === 2) {
            const scroller = `q('.resource-body [data-virtuoso-scroller]')`;
            await evaluate(`${scroller}.scrollLeft = ${scroller}.scrollWidth`);
            await until(`${scroller}.scrollLeft > 0`);
            const shot = await capture('scrolled', ...list);
            await checkRowEdges(join(dir, 'scrolled.png'), shot, evaluate);
            await evaluate(`${scroller}.scrollLeft = 0`);
            continue;
        }
        await hover('button("Filter by CPU")');
        await press('Filter by CPU');
        await until('q(".resource-column-filter")');
        const filter = '.resource-column-filter', anchor = 'button[aria-label="Filter by CPU"]';
        const { bounds } = await capture('filter-' + zoom, filter, anchor);
        assert.ok(Math.abs(bounds[filter].y - bounds[anchor].y - bounds[anchor].height - 4) < 2, 'Detached filter');
        await dismiss(filter);
    }
    await resize(850, 540, 1.25);
    // At this fractional scale WebKit used to lose part of the header rule.
    await nodeList('fractional');
    await checkRowEdges(join(dir, 'fractional.png'), shots.at(-1), evaluate);
    await press('Choose columns');
    await until('q(".column-dialog[open]")');
    await capture('columns', '.column-dialog', '.column-dialog header', '.column-dialog footer');
    await press('Close column settings');
    await resize(1140, 720);
    await theme('dark');
    await press('Overview', '.workspace-sidebar nav button');
    await until('q(".metric-breakdown")');
    await resize(840, 560, 1.4);
    // A minimized inspector reduces the scrollport below the last summary row.
    await evaluate('q(".metric-breakdown").scrollIntoView({block: "center"})');
    await capture('metrics', '.metric-breakdown');
    await resize(1140, 720);
    await press('Pods', '.workspace-sidebar nav button');
    await until('q("h1")?.innerText === "Pods" && q("td[data-field=name]")', 20000);
    await resize(930, 550, 1.35);
    const pods = await capture('pods', ...list);
    await checkRowEdges(join(dir, 'pods.png'), pods, evaluate);
    for (const [title, target, menu] of [
        ['actions', `q('button[aria-label^="Actions for "]')`, '[role=group][aria-label^="Actions for "]'],
        ['refresh', `q('button[aria-label^="Resource refresh mode"]')`, '[role=menu][aria-label="Resource refresh mode"]'],
        ['help', 'button("Search syntax help")', '.resource-search-help'],
        ['namespaces', 'button("All Namespaces")', '[role=listbox][aria-label^="Select Namespace"]'],
    ]) {
        await click(target);
        await until(`q(${JSON.stringify(menu)})`);
        await capture(title, menu);
        await dismiss(menu);
    }
    await press('Open command palette');
    await until('q(".command-window")');
    await resize(805, 495, 1.65);
    await capture('commands', '.command-window', '.command-window input', '.command-window aside', '.command-window footer');
    await evaluate(`q('.command-window input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until('!q(".command-window")');

    await resize(1140, 720);
    await press('More');
    await until('q("[role=menuitem]")');
    await capture('more', '[role=menu][aria-label=More]');
    await press('Settings', '[role=menuitem]');
    await press('Appearance', 'dialog nav button');
    await until('q(".preference-section-head")?.innerText.includes("Appearance")');
    const settings = ['.settings-head', '.settings-search input', '.settings-foot', '.preference-nav [aria-current=page]'];
    await capture('appearance', ...settings);
    await check(`getComputedStyle(q('.settings-search input')).borderWidth === '0px'`, 'Double search border');
    await check(`[...document.querySelectorAll('dialog select.workspace-control')].some(el =>
        el.offsetHeight >= 30 && getComputedStyle(el).backgroundImage !== 'none')`, 'Missing select chevron');
    await press('Logs', 'dialog nav button');
    await until('q(".preference-logs")');
    await resize(800, 535, 1.25);
    await capture('log-preview', ...settings, 'input[aria-label="Search sample logs"]');
    await resize(1140, 720);
    await press('Plugins', 'dialog nav button');
    await press('Add plugin');
    await resize(795, 511, 1.45);
    await until(`q('.preference-nav [aria-current=page]').getBoundingClientRect().right <= q('.preference-nav').getBoundingClientRect().right + 1`);
    await until('q(".plugin-link-form input")');
    await capture('add-plugin', ...settings, '.plugin-link-form input', '.plugin-link-form button');
    await resize(1140, 720);
    await press('AI', 'dialog nav button');
    await until('q(".provider-trigger") && !q(".provider-trigger").disabled', 30000);
    await press('AI provider');
    await until('q(".provider-options")');
    for (const [w, h, zoom] of [[1140, 720, 1], [910, 560, 1.25], [1100, 635, 2]]) {
        await resize(w, h, zoom);
        const { bounds } = await capture('providers-' + zoom, '.provider-trigger', '.provider-options');
        const button = bounds['.provider-trigger'], menu = bounds['.provider-options'];
        assert.ok(menu.height > 100 && Math.min(Math.abs(button.y - menu.y - menu.height - 4),
            Math.abs(menu.y - button.y - button.height - 4)) < 2, 'Provider list detached from control');
    }
    await evaluate(`
        const pane = q('.preference-content');
        pane.scrollTop = pane.scrollHeight;
    `);
    await until(`!q('.provider-options') && q('.provider-trigger').getAttribute('aria-expanded') === 'false'`);
    await capture('provider-scrolled', ...settings);
    await press('Close Settings');
    await until('!q(".settings-dialog[open]")');

    // Use the same short workspace, with a minimized tab strip, for the
    // editor and the bundled tools. No scans, log fetches or edits are needed.
    const navigate = async label => {
        await resize(1140, 720);
        await press(label, '.workspace-sidebar nav button');
    };
    await navigate('ConfigMaps');
    await until('q("h1")?.innerText === "ConfigMaps" && q("td[data-field=name]")');
    await click('q("td[data-field=name]")');
    await until(`q('.data-editor input[aria-label="Search keys"]')`);
    await resize(880, 560, 1.35);
    const keys = 'input[aria-label="Search keys"]';
    const editor = await capture('configmap', keys, '.data-keys');
    assert.ok(editor.bounds[keys].width >= 160, 'Key search too narrow');
    await press('Back to ConfigMaps');
    await resize(1140, 720);
    const nav = '.workspace-sidebar nav button';
    if (!await evaluate(`return !!button('RBAC Checker', '${nav}')`)) await press('DIAGNOSTICS', nav);
    for (const [label, name, ...controls] of [
        ['RBAC Checker', 'rbac', '.access-review .workspace-segment', '.access-fields input'],
        ['Issue Detector', 'issues', 'select[aria-label="Namespace"]', 'select[aria-label="Category"]'],
        ['Multi-Pod Logs', 'multi-logs', '.diagnostic-workspace button[aria-pressed]'],
        ['Scratch Pad', 'scratch-pad', 'select[aria-label="Syntax highlighting"]', 'footer [role=status]'],
    ]) {
        await navigate(label);
        await until(`q(${JSON.stringify(controls[0])})?.offsetWidth`);
        if (name === 'scratch-pad') await until('q(".monaco-editor .view-lines")?.offsetHeight', 20000);
        await resize(880, 560, 1.35);
        await capture(name, '.workspace-page-head h1', ...controls);
        if (name === 'multi-logs') {
            await check(`Math.abs(button('Fetch Logs').getBoundingClientRect().top -
                button('Follow · 3s').getBoundingClientRect().top) < 2`, 'Separated log actions');
        }
    }
    if (!values.offscreen) {
        const { click, hover } = shots.at(-1).trusted;
        assert.ok(click && hover, 'Missing native input checks');
        console.log(`Verified ${click} trusted clicks and ${hover} trusted hovers`);
    }
}

function writeGallery(passed) {
    const trusted = shots.at(-1)?.trusted;
    // Names and theme IDs are fixed by this scenario. No cluster data goes into markup.
    const items = shots.map(({ name, width, height, zoom, theme, issues }) => `
        <a href="${name}.png">
            <img src="${name}.png" alt="${name}" loading="lazy">
            <b>${name.replaceAll('-', ' ')}${issues.length ? ' · check layout' : ''}</b>
            <small>${theme} · ${width} × ${height} · ${Math.round(zoom * 100)}%</small>
        </a>`).join('');
    writeFileSync(join(dir, 'captures.json'), JSON.stringify({ passed, offscreen: values.offscreen, shots }, null, 2));
    writeFileSync(join(dir, 'index.html'), `<!doctype html>
        <html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Kubikles desktop captures</title>
        <style>
            :root{font:15px system-ui;color-scheme:light dark}body{margin:3vw}h1{font-size:22px}
            main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(390px,100%),1fr));gap:20px}
            main a{display:grid;gap:6px;padding:12px;color:inherit;text-decoration:none;border:1px solid #8994a654;border-radius:9px}
            main a:hover{border-color:#5082ed}img{width:100%;aspect-ratio:1.6;object-fit:contain;background:#8994a620;margin-bottom:6px}
        </style><h1>Kubikles · ${passed ? 'Passed' : 'Incomplete'}</h1>
        <p>macOS WKWebView · ${values.offscreen ? 'Hidden window with simulated input' : 'Visible window with AppKit input'} · In-memory cluster ·
        <a href="captures.json">Measurements</a></p>
        ${trusted ? `<p>Verified on target · ${trusted.click} trusted clicks · ${trusted.hover} trusted hovers</p>` : ''}
        <p>Select a capture for full resolution. Window buttons are measured separately.</p>
        <main>${items}</main></html>`);
}

let passed = false;
try {
    await desktop(values, async driver => {
        try { await exercise(driver); }
        catch (error) {
            await driver.snapshot(join(dir, 'failure.png')).catch(() => {});
            throw error;
        }
    });
    passed = true;
    console.log(`Verified ${shots.length} desktop captures`);
} finally {
    writeGallery(passed);
    console.log(join(dir, 'index.html'));
}
