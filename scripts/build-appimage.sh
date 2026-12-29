#!/usr/bin/env bash
# Build AppImage for Kubikles
# The desktop executable uses the target system GTK4 and WebKitGTK libraries.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
BUILD_DIR="$PROJECT_ROOT/build"
APPDIR="$BUILD_DIR/Kubikles.AppDir"
ARCH="${ARCH:-$(uname -m)}"
APPIMAGETOOL="$BUILD_DIR/appimagetool-$ARCH.AppImage"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

info() { echo -e "${BLUE}[INFO]${NC} $1"; }
success() { echo -e "${GREEN}[OK]${NC} $1"; }
error() { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }

# Download appimagetool if not present
download_appimagetool() {
    if [[ -x "$APPIMAGETOOL" ]]; then
        info "appimagetool already present"
        return 0
    fi

    info "Downloading appimagetool..."
    curl -L -o "$APPIMAGETOOL" \
        "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-$ARCH.AppImage"
    chmod +x "$APPIMAGETOOL"
    success "appimagetool downloaded"
}

# Build for the same architecture as the AppImage runtime.
build_binary() {
    case "$ARCH" in
        x86_64) goarch=amd64 ;;
        aarch64) goarch=arm64 ;;
        *) error "Unsupported AppImage architecture $ARCH" ;;
    esac
    make "build-linux-$goarch"
}

# Create AppDir structure
create_appdir() {
    info "Creating AppDir structure..."

    rm -rf "$APPDIR"
    mkdir -p "$APPDIR/usr/bin"
    mkdir -p "$APPDIR/usr/share/icons/hicolor/256x256/apps"

    # Copy binary
    cp "$BUILD_DIR/bin/Kubikles-linux-$goarch" "$APPDIR/usr/bin/kubikles"

    # Copy desktop file
    cp "$BUILD_DIR/appimage/kubikles.desktop" "$APPDIR/"

    # Copy icon (square app icon, not the landscape logo)
    cp "$PROJECT_ROOT/build/appicon.png" \
        "$APPDIR/usr/share/icons/hicolor/256x256/apps/kubikles.png"
    cp "$PROJECT_ROOT/build/appicon.png" \
        "$APPDIR/kubikles.png"

    # Create AppRun script
    cat > "$APPDIR/AppRun" << 'EOF'
#!/bin/bash
SELF=$(readlink -f "$0")
HERE=${SELF%/*}
export PATH="${HERE}/usr/bin:${PATH}"
exec "${HERE}/usr/bin/kubikles" "$@"
EOF
    chmod +x "$APPDIR/AppRun"

    success "AppDir created"
}

# Create the AppImage
create_appimage() {
    info "Creating AppImage..."

    cd "$BUILD_DIR"

    # Extract appimagetool if FUSE is not available (common in containers/CI)
    if ! "$APPIMAGETOOL" --version &>/dev/null 2>&1; then
        info "Extracting appimagetool (FUSE not available)..."
        "$APPIMAGETOOL" --appimage-extract &>/dev/null
        ./squashfs-root/AppRun "$APPDIR" "Kubikles-$ARCH.AppImage"
        rm -rf squashfs-root
    else
        "$APPIMAGETOOL" "$APPDIR" "Kubikles-$ARCH.AppImage"
    fi

    chmod +x "Kubikles-$ARCH.AppImage"

    success "AppImage created: $BUILD_DIR/Kubikles-$ARCH.AppImage"
}

# Main
main() {
    echo ""
    echo "=========================================="
    echo "  Kubikles AppImage Builder"
    echo "=========================================="
    echo ""

    cd "$PROJECT_ROOT"

    [[ "$(uname -s)" == Linux ]] || error "Build AppImages on Linux"
    build_binary
    download_appimagetool
    create_appdir
    create_appimage

    echo ""
    echo "=========================================="
    success "Build complete!"
    echo "=========================================="
    echo ""
    echo "Output: $BUILD_DIR/Kubikles-$ARCH.AppImage"
    echo ""
    echo "To run:"
    echo "  ./build/Kubikles-$ARCH.AppImage"
    echo ""
    echo "Note: Target systems need GTK4 and WebKitGTK 6.0 runtime libraries."
    echo "See docs/linux.md for installation instructions."
    echo ""
}

main "$@"
