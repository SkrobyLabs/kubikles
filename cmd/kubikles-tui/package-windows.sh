#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
out=build/bin/tui
mkdir -p "$out"
for arch in amd64 arm64; do
    GOOS=windows GOARCH="$arch" CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$out/kubikles-tui-windows-$arch.exe" ./cmd/kubikles-tui
done
cd "$out"
if command -v sha256sum >/dev/null; then
    sha256sum kubikles-tui-windows-amd64.exe kubikles-tui-windows-arm64.exe > SHA256SUMS-windows
else
    shasum -a 256 kubikles-tui-windows-amd64.exe kubikles-tui-windows-arm64.exe > SHA256SUMS-windows
fi
