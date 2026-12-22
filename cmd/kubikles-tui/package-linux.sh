#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
out=build/bin/tui
mkdir -p "$out"
export COPYFILE_DISABLE=1
for arch in amd64 arm64; do
    binary="$out/kubikles-linux-$arch"
    GOOS=linux GOARCH="$arch" CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$binary" ./cmd/kubikles-tui
    bundle="$out/linux-$arch"
    mkdir -p "$bundle"
    cp "$binary" "$bundle/kubikles-tui"
    cp cmd/kubikles-tui/README.md LICENSE "$bundle/"
    (
        cd "$bundle"
        if command -v sha256sum >/dev/null; then
            sha256sum kubikles-tui > SHA256SUMS
        else
            shasum -a 256 kubikles-tui > SHA256SUMS
        fi
    )
    tar -czf "$out/kubikles-tui-linux-$arch.tar.gz" -C "$bundle" kubikles-tui SHA256SUMS README.md LICENSE
done
