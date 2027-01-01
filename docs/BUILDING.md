# Building

## Linux

On Debian or Ubuntu:

```sh
sudo apt install build-essential pkg-config libssl-dev zlib1g-dev libbz2-dev liblzma-dev \
  libzstd-dev libbrotli-dev libpng-dev libjpeg-dev libwebp-dev libfreetype-dev \
  libfontconfig-dev libevent-dev libx11-dev libxt-dev
```

Then, in the source folder:

```sh
mkdir build && cd build
../configure --enable-graphics --enable-utf8 --with-x
make -j"$(nproc)"
LINKS_PLUGINS=../plugins ./links -g
```

`make` may warn that `aclocal` or `automake` is missing, even when they're installed. That's harmless.

Links looks for the bundled plugins in a `plugins` folder next to the program. To install by hand:

```sh
mkdir -p ~/links-focus && cp links ~/links-focus/ && cp -r ../plugins ~/links-focus/
~/links-focus/links -g
```

Building again on top of an old build folder can fail if the `configure` options differ. Use a new folder.

## The JavaScript side

The generated files are included, so Node.js is needed only after you edit something in `lxrt/`:

```sh
cd lxrt
npm install
node build.mjs
```

Plugins in `plugins/` aren't compiled. Restart Links to load an edited one. After changing a library version, run `node licenses.mjs > ../licenses/javascript-libraries.txt`.

## Windows installer, from Linux

`windows/build.sh` makes both programs, collects the DLLs and builds the installer.

You need `makensis` (package `nsis`), and:

1. **A Cygwin tree** (the "sysroot"): the `cygwin`, `cygwin-devel`, `w32api-headers`, `w32api-runtime` packages, and the library and `-devel` packages for OpenSSL, zlib, bzip2, xz, zstd, brotli, libpng, libjpeg-turbo and libwebp. Unpack them into one folder.
2. **A cross-compiler** for `x86_64-pc-cygwin`, using that tree. This release used GCC 13.3.0 and binutils 2.43.1. If linking can't find `-lkernel32`, link the files in `usr/lib/w32api` into `usr/lib`.

Then:

```sh
export PATH=/path/to/toolchain/bin:$PATH
SYSROOT=/path/to/sysroot windows/build.sh /path/to/output
```

`windows/cygcc` is a small compiler wrapper. Links' `configure` is old, and looks for test programs without the `.exe` ending.

libevent is left out on purpose: with it, the browser stopped loading pages in Wine, and Links works well without it.

## Windows, on Windows

In a [Cygwin](https://cygwin.com/) shell with `gcc-core`, `make`, `pkg-config` and the `-devel` packages above:

```sh
mkdir build && cd build
CPPFLAGS="-DUSE_WIN32_HEAP" ../configure --disable-utf8 --enable-graphics --without-x --without-libevent
make LDFLAGS="-mwindows -Wl,--stack,8388608"
```

For text mode use `--enable-utf8 --disable-graphics` and leave out `-mwindows`. This route follows the way Links itself is built for Windows, but wasn't tried for this release.

## Testing the Windows build in Wine

Wine 9 can't run Cygwin's `pipe()`, so the normal program hangs there. That's a gap in Wine. For testing, link a replacement `pipe()` that uses a loopback connection, through `EXTRA_LDFLAGS="-Wl,--wrap=pipe your-shim.o"`. Never ship that build.
