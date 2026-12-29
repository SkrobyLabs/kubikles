# Linux support

The Wails 3 desktop uses GTK4 and WebKitGTK 6.0. Install the packages that match your distribution. The CGO-free server built with `make build-headless` runs without either library.

## Desktop runtime

```bash
# Debian 13 or Ubuntu 24.04 and later
sudo apt install libgtk-4-1 libwebkitgtk-6.0-4 libx11-6

# Arch, CachyOS or Manjaro
sudo pacman -S gtk4 webkitgtk-6.0 libx11

# Fedora
sudo dnf install gtk4 webkitgtk6.0 libX11
```

## Build from source

Install the [Go and Node toolchains](getting-started.md). Run `make setup` for the full setup or install the build packages yourself.

```bash
# Debian or Ubuntu
sudo apt install build-essential pkg-config libgtk-4-dev libwebkitgtk-6.0-dev libx11-dev

# Arch
sudo pacman -S base-devel gtk4 webkitgtk-6.0 libx11

# Fedora
sudo dnf install make gcc-c++ gtk4-devel webkitgtk6.0-devel libX11-devel

# From the repository root
make install-wails
make build
```

For a container build with the target libraries installed, use the Dockerfile below. Docker selects its native architecture by default. To cross-build, add `--platform linux/amd64` or `--platform linux/arm64` on a builder with the corresponding platform support.

```bash
docker build -f Dockerfile.linux-build --target binary --output type=local,dest=build/bin .
```

## AppImage

On a Linux host with the build dependencies, run `make build-appimage`. The script downloads appimagetool on first use and produces `build/Kubikles-x86_64.AppImage` or `build/Kubikles-aarch64.AppImage`. The target machine still needs the desktop runtime packages above.
