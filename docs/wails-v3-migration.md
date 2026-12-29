# Wails 3 migration

The desktop host moved from Wails 2.11.0 to [Wails 3.2.0](https://github.com/wailsapp/wails/releases/tag/v3.2.0) on `feature/migrate-wails`. The release baseline is `fc2ac762`. The React UI, browser API, Companion access rules and standalone headless binary remain in place. There is no cluster or configuration conversion step.

## Order of work

1. **Record the baseline.** Check the current frontend tests, types and production build. Inventory the native window, menus, dialogs, file drop, event payloads, bulk requests, generated models, test hook and release targets.
2. **Isolate the desktop host.** Move native calls behind desktop-only Go code. Register the app as a v3 service, preserve plugin startup ordering and shutdown, and keep the bulk and compressed asset handlers. Build headless with CGO disabled and check that its dependency graph excludes the desktop runtime.
3. **Switch the frontend bridge.** Use the matching v3 runtime and generated TypeScript bindings. Keep the existing application imports behind the adapters. Test event argument order, individual unsubscribe, server dispatch, desktop-only methods and bulk fallback. Keep the browser and Companion entry points independent of the native runtime.
4. **Switch builds and packaging.** Pin Go 1.26 or newer and matching Wails tooling. Update development, production, lite, profiling, CI, container and Linux GTK4/WebKitGTK 6.0 builds. Preserve archive names, application identity, icons, build metadata and server-only targets.
5. **Verify integration.** Run Go tests and vet, frontend tests and type checking, regenerate bindings and check for drift. Exercise a packaged desktop, the isolated macOS debug cluster walkthrough and browser workflows. Check release builds on available targets and record any platform checks still pending.

## Compatibility decisions

- Keep the macOS bundle identifier and the production WebView origin. WebKit uses `wails://wails/` on macOS and Linux. WebView2 uses `http://wails.localhost/` on Windows. Changing the origin would hide existing local storage.
- Register the application as a service before opening the window. Complete plugin startup before React reads its first catalog. Send the complete argument list as the Wails event payload so listeners receive a single array intact.
- Load the native runtime and generated services only in a desktop window. The application adapter checks exported method names and arity against the generated service. The shared UI retains its existing model types and handles nullable JSON from both transports.
- Check the native clipboard result in a separate desktop service. Wails 3.2's JavaScript API discards the operating system's success flag. Linux reports success when it dispatches the write.
- Commit generated TypeScript and verify regeneration in CI. Normal builds reuse the bindings. After changing the Go API, run `make generate` and review the generated files together with the shared adapter.

## Migration verification

All application checks used isolated temporary homes, offline contexts or simulated cluster data.

| Area | Verified locally |
| --- | --- |
| Source and build | A clean checkout regenerated the TypeScript bindings, row schemas and server dispatcher with no diff. Go module tidiness, vet, race tests with Helm, CGO-free headless tests, TypeScript and frontend unit tests passed. Lint passed on the migration diff. Repository-wide lint still reports findings on unchanged lines. |
| macOS | Built Intel and Apple Silicon bundles with verified ad hoc signatures. Tested the Vite development server, production assets, lite build, WebView event delivery, synthetic file drops and the offscreen debug-cluster walkthrough on Apple Silicon. A Wails 3 test app read a local storage value saved by a Wails 2 fixture using the same test bundle identifier and home. |
| Linux | Built on ARM64 with GTK4 and WebKitGTK 6.0. The offline Xvfb test covered startup, context switching, bulk requests, events, clipboard readback, dialog titles and cancellation, and shutdown. Docker storage constraints required a temporary in-memory compiler cache. The test container blocked nested namespaces, so its WebKit sandbox was disabled for that isolated run only. |
| Windows | Cross-compiled amd64 and arm64 GUI executables with the icon, manifest and version resource. |
| Browser and server | Exercised the standalone and desktop `-server` modes with Chromium. Verified compressed scripts, HTTP calls, WebSocket connection and bulk requests without native IPC. The plugin, logs and Companion browser suites passed. Both Linux headless architectures built with CGO disabled. |

### Repeating the checks

Follow [getting started](getting-started.md) to install the toolchain. Start from a clean checkout so generated changes are easy to spot.

```sh
make generate
git status --short
make test typecheck frontend-build
go vet -tags helm ./...
go test -tags helm -race -count=1 -timeout 15m ./...
CGO_ENABLED=0 go test -tags "headless helm" -count=1 -timeout 15m ./...
make build build-headless
KUBIKLES_E2E_BUILT=1 npm --prefix frontend run test:plugins:e2e
npm --prefix frontend run test:logs:e2e
npm --prefix frontend run test:companion:e2e
```

The browser suites require Playwright's Chromium and WebKit. For macOS, use the [desktop walkthrough](desktop-rendering.md). See [build targets](../build/README.md) for the platform packages.

### Before distribution

- Run the visible macOS walkthrough in an unlocked session. The migration run used offscreen input because the session was locked. Check menu actions, title bar interaction and physical file drops on each desktop OS.
- Launch the Windows builds on WebView2 and check an upgrade with saved preferences. Check the Linux desktop with the default sandbox and a normal display session. Exercise the AppImage on its target distribution if shipping it.
- Verify final archives and any distribution signing in release CI. Use a designated test cluster and a phone for live Kubernetes and Companion checks.

## Rollback

Keep the previous release artifacts available while testing. If a release check fails, redeploy the previous binary or build the baseline in a separate checkout with its original lockfiles and toolchain. Revert the migration together so the host, JavaScript runtime, generated bindings and build tools always match.

See the [Wails migration guide](https://wails.io/migration/v2-to-v3/) and [desktop test instructions](desktop-rendering.md).
