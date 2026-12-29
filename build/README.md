# Wails 3 builds

Start with [getting started](../docs/getting-started.md). Run commands from the repository root. The Makefile is shared by CI and the root Taskfile. `wails3 build` and `wails3 package` use the same native build as `make build`. `build/config.yml` controls the Wails development watcher.

| Command | Output in `build/bin/` |
| --- | --- |
| `make build` or `make build-release` | `kubikles.app`, `kubikles.exe` or `kubikles` for the host OS |
| `make build-lite` or `make build-release-lite` | Same name, with Helm omitted |
| `make build-mac-arm build-mac` | `Kubikles-arm64.app` and `Kubikles-amd64.app` |
| `make build-windows-amd64 build-windows-arm64` | `Kubikles-amd64.exe` and `Kubikles-arm64.exe` |
| `make build-linux-amd64` or `make build-linux-arm64` | `Kubikles-linux-<arch>` |
| `make build-headless` | `kubikles-server` |
| `make build-headless-all` | `kubikles-server-linux-<arch>` for amd64 and arm64 |

Build macOS bundles on macOS. The build script applies and verifies an ad hoc signature. Distribution with Developer ID signing and notarization requires a separate release step. Windows builds use CGO-free Go cross-compilation and include the manifest, version information and icon in a temporary resource object. [Linux builds](../docs/linux.md) require a compiler and GTK4 development libraries for the target architecture.

## Maintained assets

- Edit `build/appicon.svg` and run `make appicon` with ImageMagick to update the tracked desktop PNG and Companion icons. The Wails CLI converts the PNG to ICNS and ICO files during packaging.
- Keep the application identifier and version in `config.yml`, `darwin/Info.plist` and `windows/` consistent. The macOS executable inside every bundle is named `kubikles`.
- Keep the production WebView origin stable so users retain access to saved preferences. macOS and Linux use `wails://wails/`. Windows uses `http://wails.localhost/`.
- Commit the output of `make bindings` after changing Go methods or models. Browser and headless builds consume the checked-in TypeScript interfaces. The native runtime is loaded only in a Wails WebView.
