# Check rendering in the desktop app

Use the macOS desktop test to check the real Wails window, Go bridge, plugins, embedded frontend and WKWebView. It creates a disposable app bundle with a unique bundle ID and home directory. It starts with an offline kubeconfig and switches to the built-in debug cluster with simulated metrics. No working cluster, provider account or screen recording permission is required.

## Run on macOS

Install the [desktop prerequisites](getting-started.md), Xcode Command Line Tools and frontend dependencies. Run either mode from the repository root. The test uses `make frontend-build` to prepare the frontend icon and compressed assets on a fresh checkout.

```sh
npm --prefix frontend run test:desktop
```

Keep the test window visible until it exits. The driver sends AppKit mouse events directly to the test window without moving your pointer. For each click and hover, it checks that WebKit delivered a trusted event to the intended control within two pixels of the requested position. The driver uses the bridge to switch themes, resize the window and change UI zoom. It simulates Escape in the command palette.

For a locked or occluded session, use the hidden window mode.

```sh
npm --prefix frontend run test:desktop -- --offscreen
```

This still needs an active macOS login session. The test hides the window, supplies animation frames and visibility events, disables transitions and uses simulated DOM pointer events. WebKit still lays out and paints the app. Use a visible run to check native input and transitions.

Both modes rebuild the frontend and compile a tagged test application. To repeat a check using the current compressed frontend assets, add `--built`. Let `make frontend-build` finish before compiling Go code that embeds `frontend/dist`. Avoid concurrent builds in this checkout.

## Review the result

Open `index.html` in the output folder after a run. Select a thumbnail for the original PNG. The default output directory is `frontend/node_modules/.cache/desktop-render`. To keep runs separate, pass `--output` with an absolute directory or a path relative to `frontend`.

- `captures.json` records the theme, zoom, measured window controls, element bounds, hit tests and sampled border coverage. Visible runs also record cumulative counts of verified clicks and hovers per capture. A failed check exits nonzero. If the window is available, the driver also writes `failure.png`.
- Check that a list and the inspector each have room to work. Narrow views should offer a way back to the list. Scroll inside the table, menus and dialog bodies to reach overflow.
- Check that headings and labels are separated, values line up, and no sticky cell covers a separator. The PNG check compares the header and first row separators with neighboring fills on the light Nodes list at 100%, 125% and after horizontal scrolling at 200%. It checks the dark Pods list at 135%.
- Check the CPU and memory tooltips on Nodes. Moving between meters should replace the previous tooltip. Opening node details should dismiss it.
- Inspect open filters, namespace selection, row actions, Settings, provider choices and the command palette. Scroll Settings past the provider control to check dismissal. Look for a single clear focus or border treatment, readable selected states and unobscured primary actions.
- Check the compact ConfigMap editor, RBAC Checker, Issue Detector, Multi-Pod Logs and Scratch Pad with the inspector minimized. Editing, scanning and live log requests are outside this walkthrough.

WebKit captures only the test app’s web content. AppKit reports the actual window button positions separately. OS-owned menus, titlebar buttons, other windows and the desktop are outside the PNG. Check system menus and native Windows and Linux rendering on those platforms. The debug cluster cannot verify production behavior. Resource counts, metric samples and ages can change, so the checks use geometry and local pixel contrast instead of exact full-frame comparisons.

## Repeat in browsers

With Playwright Chromium and WebKit installed, run the focused checks from `frontend`.

```sh
npm run test:plugins:e2e -- -g 'zoomed |a minimized inspector|Mac title bar|meter breakdown fits'
npm run build
KUBIKLES_E2E_BUILT=1 npm run test:plugins:e2e -- --browser=webkit -g 'zoomed |a minimized inspector|Mac title bar|meter breakdown fits'
```

These checks use a simulated application bridge. They also cover keyboard navigation in long menus and switching views with a minimized inspector. Omit `-g` and its pattern for the full desktop browser suite.

## Extend the checks

Add desktop scenarios to [render.mjs](../frontend/e2e/desktop/render.mjs). Wait for the intended control or data, exercise the interaction, then capture the state and assert the relevant bounds or relationships. Use [rendering.ts](../frontend/e2e/plugins/rendering.ts) for browser checks that must detect occlusion before a click scrolls the target into view.

The desktop driver uses the existing token-protected loopback test hook on an ephemeral port. The WebKit snapshot and local pointer operations compile only with the macOS `e2e` build tag. The in-memory cluster also requires `debugcluster`. Keep both tags out of release builds.
