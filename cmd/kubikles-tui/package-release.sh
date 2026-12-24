#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
out="$PWD/build/bin/tui/release"
mkdir -p "$out"
stage=$(mktemp -d "$out/.stage.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
cp cmd/kubikles-tui/README.md LICENSE "$stage/"
for os in darwin linux windows; do
    platform=$os
    exe=kubikles-tui
    case "$os" in
        darwin) platform=macos ;;
        windows) exe=kubikles-tui.exe ;;
    esac
    for arch in amd64 arm64; do
        archive="Kubikles-tui-$platform-$arch.zip"
        GOOS=$os GOARCH=$arch CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$stage/$exe" ./cmd/kubikles-tui
        (
            cd "$stage"
            if command -v sha256sum >/dev/null; then
                sha256sum "$exe" > SHA256SUMS
            else
                shasum -a 256 "$exe" > SHA256SUMS
            fi
            zip -Xq "$archive" "$exe" SHA256SUMS LICENSE README.md
            unzip -tq "$archive"
            mv "$archive" "$out/"
        )
    done
done
