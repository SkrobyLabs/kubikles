#!/usr/bin/env bash
# Called by Make after the UI and platform icons are ready.
set -euo pipefail

target=$1
name=$2
tags=$3
mode=$4
export GOOS=${target%/*} GOARCH=${target#*/}
output="build/bin/$name"
ldflags=$VERSION_LDFLAGS
flags=(-buildvcs=false)
mkdir -p build/bin

if [[ $mode != dev ]]; then
    tags="production $tags"
    ldflags="-s -w $ldflags"
    flags+=(-trimpath)
fi
if [[ $mode == pgo ]]; then
    flags+=("-pgo=$PGO_FILE")
fi

case $GOOS in
    darwin)
        export CGO_ENABLED=1 MACOSX_DEPLOYMENT_TARGET=12.0
        export CGO_CFLAGS="-mmacosx-version-min=12.0 ${CGO_CFLAGS:-}"
        export CGO_LDFLAGS="-mmacosx-version-min=12.0 ${CGO_LDFLAGS:-}"
        if [[ $mode != dev ]]; then
            bundle="$output.app"
            mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
            cp build/darwin/Info.plist "$bundle/Contents/"
            cp build/darwin/icons.icns "$bundle/Contents/Resources/"
            output="$bundle/Contents/MacOS/kubikles"
        fi
        ;;
    windows)
        export CGO_ENABLED=0
        output="$output.exe"
        if [[ $mode != dev ]]; then
            ldflags="-H windowsgui $ldflags"
            resource="kubikles_windows_$GOARCH.syso"
            trap 'rm -f "$resource"' EXIT
            "$WAILS3" generate syso -arch "$GOARCH" -icon build/windows/icon.ico \
                -manifest build/windows/wails.exe.manifest -info build/windows/info.json -out "$resource"
        fi
        ;;
    linux)
        export CGO_ENABLED=1
        ;;
    *)
        echo "Unsupported desktop target $target" >&2
        exit 1
        ;;
esac

go build "${flags[@]}" -tags "$tags" -ldflags "$ldflags" -o "$output" .
if [[ $GOOS == darwin && $mode != dev ]]; then
    codesign --force --sign - --timestamp=none "$bundle"
    codesign --verify --strict "$bundle"
fi
echo "Built $output"
