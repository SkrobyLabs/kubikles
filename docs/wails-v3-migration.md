# Wails 3 migration

Move the desktop host from Wails 2.11.0 to [Wails 3.2.0](https://github.com/wailsapp/wails/releases/tag/v3.2.0) on `feature/migrate-wails`. Keep the React UI, the browser API, the Companion access rules and the standalone headless binary. The release baseline is `fc2ac762`. No cluster, user data or configuration migration is planned.

## Order of work

1. **Record the baseline.** Check the current frontend tests, types and production build. Inventory the native window, menus, dialogs, file drop, event payloads, bulk requests, generated models, test hook and release targets.
2. **Isolate the desktop host.** Move native calls behind desktop-only Go code. Register the app as a v3 service, preserve plugin startup ordering and shutdown, and keep the bulk and compressed asset handlers. Build headless with CGO disabled and check that its dependency graph excludes the desktop runtime.
3. **Switch the frontend bridge.** Use the matching v3 runtime and generated TypeScript bindings. Keep the existing application imports behind the adapters. Test event argument order, individual unsubscribe, server dispatch, desktop-only methods and bulk fallback. Keep the browser and Companion entry points independent of the native runtime.
4. **Switch builds and packaging.** Pin Go 1.26 or newer and matching Wails tooling. Update development, production, lite, profiling, CI, container and Linux GTK4/WebKitGTK 6.0 builds. Preserve archive names, application identity, icons, build metadata and server-only targets.
5. **Verify integration.** Run Go tests and vet, frontend tests and type checking, regenerate bindings and check for drift. Exercise a packaged desktop, the isolated macOS debug cluster walkthrough and browser workflows. Check release builds on available targets and record any platform checks still pending.

## Release checks

- The first window loads plugins before React takes its snapshot. Links, menus, native dialogs, file drop, window controls and shutdown keep their existing behavior. The desktop test hook is absent from production.
- Go calls and events work in the WebView. Browser calls use the existing HTTP/WebSocket protocol. Same-origin bulk requests and compressed assets work in both modes. Companion keeps its separate entry point and restricted API.
- A fresh checkout can build the frontend, run tests, regenerate types and build the desktop and headless variants. Release archives contain the expected executable or app bundle.

## Rollback

Keep the previous release artifacts available while testing. If a release check fails, redeploy the previous binary or build the baseline in a separate checkout with its original lockfiles and toolchain. Revert the migration together so the host, JavaScript runtime, generated bindings and build tools always match.

See the [Wails migration guide](https://wails.io/migration/v2-to-v3/) and [desktop test instructions](desktop-rendering.md).
