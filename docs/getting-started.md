# Getting Started

## Prerequisites

Install [Go 1.26 or later](https://go.dev/dl/), [Node.js](https://nodejs.org/) with npm (CI uses Node 22), Git, GNU Make and Bash. Use Git Bash or MSYS on Windows. The desktop app uses WebView2 on Windows, WebKit on macOS 12 or later and [GTK4 with WebKitGTK 6.0 on Linux](linux.md). macOS builds require the Xcode command line tools.

## Installation

From the repository root, install the Wails 3 CLI version pinned in `go.mod` and the locked JavaScript dependencies.

```bash
make install-wails
export PATH="$(go env GOPATH)/bin:$PATH"
wails3 version
make install-frontend
```

If you use a custom `GOBIN`, add that directory to your path. For a worktree-local install, run `GOBIN="$PWD/bin" make install-wails`. Make looks for `wails3` on your path first, then in the checkout's `bin/` directory. Use `make dev WAILS3="$PWD/bin/wails3"` to select the local copy explicitly. The Go host, CLI and `@wailsio/runtime` dependency must have matching versions.

If you use `make lint` or the optional pre-commit hook, check `golangci-lint version`. The linter must be compiled with a Go version at least as new as the project's. For the existing v1 configuration, you can build a local copy with the module's toolchain.

```bash
GOTOOLCHAIN="$(go env GOVERSION)" GOBIN="$PWD/bin" go install github.com/golangci/golangci-lint/cmd/golangci-lint@v1.64.8
export PATH="$PWD/bin:$PATH"
```

## Development

```bash
make dev
```

This runs `wails3 dev`. Vite reloads UI changes and the Wails watcher rebuilds the backend on Go edits. The development build includes Helm and the simulated debug cluster. To change the default frontend port, run `WAILS_VITE_PORT=9250 make dev`.

After changing the Go service or its models, run `make generate` and commit the updated bindings and server dispatcher with your change. For TypeScript bindings alone, run `make bindings`. Keep imports behind the adapters in `frontend/src/lib/wailsjs-adapter/` so the same UI works in server mode.

On macOS, follow the [desktop rendering guide](desktop-rendering.md) to run an isolated app with simulated cluster data. The test saves a screenshot gallery and layout measurements.

## Production Build

Build the application for the current platform with Helm included.

```bash
make build
```

Find the app in `build/bin/`. Run `make build-lite` to omit Helm. Run `make build-headless` for a standalone server with the same UI and no native toolkit requirement. See [build targets](../build/README.md) and the [migration and verification plan](wails-v3-migration.md).

## Project Structure

```
kubikles/
├── main.go              # Application entry point
├── internal/app/        # Backend methods that the frontend calls (Wails bindings)
├── pkg/k8s/             # Kubernetes client
├── frontend/            # React application
│   ├── src/
│   │   ├── features/    # Resource views (pods, deployments, etc.)
│   │   ├── components/  # Shared UI components
│   │   ├── hooks/       # Data fetching hooks
│   │   └── context/     # State management
│   └── bindings/        # Generated Wails 3 TypeScript bindings
└── build/               # Build configuration
```

## Next Steps

- See [Architecture](architecture.md) for a technical overview
- See [AI Reference](ai/README.md) for codebase patterns
