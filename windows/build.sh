#!/bin/bash
# Cross-builds Links Focus for 64-bit Windows and makes the installer.
# Needs: an x86_64-pc-cygwin compiler on PATH, SYSROOT pointing at a Cygwin tree
# with the development libraries, and makensis. See docs/BUILDING.md.
#   SYSROOT=/path/to/sysroot windows/build.sh OUTPUT_FOLDER
set -e
src=$(cd "$(dirname "$0")/.." && pwd)
out=$(mkdir -p "${1:?give an output folder}" && cd "$1" && pwd)
: "${SYSROOT:?set SYSROOT}"
export SYSROOT PKG_CONFIG_LIBDIR=$SYSROOT/usr/lib/pkgconfig PKG_CONFIG_SYSROOT_DIR=$SYSROOT
# answers to the checks that configure can only find by running a program
export ac_cv_sizeof_unsigned_short=2 ac_cv_sizeof_unsigned=4 ac_cv_sizeof_unsigned_long=8 ac_cv_sizeof_unsigned_long_long=8
export ac_cv_big_endian=no ac_cv_little_endian=yes ac_cv_rename_over_existing_files=yes ac_cv_have_gcc_assembler=yes
common="--host=x86_64-pc-cygwin --build=x86_64-pc-linux-gnu --without-x --without-openmp --without-libevent --without-libtiff --without-librsvg --without-libavif --without-freetype --enable-debuglevel=0"
stack="-Wl,--stack,8388608"
x86_64-pc-cygwin-windres --preprocessor=cat -O coff -I "$src" "$src/linkswin.rc" "$out/icon.res" 2>/dev/null ||
	(cd "$src" && x86_64-pc-cygwin-windres -O coff linkswin.rc "$out/icon.res")
one() {		# folder, configure options, CPPFLAGS, link flags
	mkdir -p "$out/$1"
	cd "$out/$1"
	[ -f Makefile ] || CC=$src/windows/cygcc CFLAGS="-DWINDOWS_RELEASE -O2 -mtune=generic" CPPFLAGS="$3" "$src/configure" $common $2 > configure.log
	make -j"$(nproc)" LDFLAGS="$4 $stack $out/icon.res $EXTRA_LDFLAGS" > make.log 2>&1 || { grep -E 'error|undefined' make.log; exit 1; }
}
one text "--enable-utf8 --disable-graphics" "" ""
one graphics "--disable-utf8 --enable-graphics" "-DUSE_WIN32_HEAP" "-mwindows"

stage=$out/stage
mkdir -p "$stage/plugins/lib" "$stage/docs"
cp "$out/text/links.exe" "$stage/links.exe"
cp "$out/graphics/links.exe" "$stage/links-g.exe"
x86_64-pc-cygwin-strip "$stage/links.exe" "$stage/links-g.exe"
# every DLL the two programs need, directly or through another DLL
todo=$(x86_64-pc-cygwin-objdump -p "$stage/links.exe" "$stage/links-g.exe" | sed -n 's/.*DLL Name: \(cyg.*\)/\1/p' | sort -u)
while [ -n "$todo" ]; do
	next=
	for d in $todo; do
		[ -f "$stage/$d" ] && continue
		cp "$SYSROOT/usr/bin/$d" "$stage/"
		next="$next $(x86_64-pc-cygwin-objdump -p "$stage/$d" | sed -n 's/.*DLL Name: \(cyg.*\)/\1/p')"
	done
	todo=$next
done
cp "$src"/plugins/*.js "$stage/plugins/"
cp "$src"/plugins/lib/*.js "$stage/plugins/lib/"
cp "$src"/docs/*.md "$stage/docs/"
cp "$src/certs/links.crt" "$src/linkswin.ico" "$src/windows/install-video-support.cmd" "$stage/"
cp "$src/README.md" "$stage/"
mkdir -p "$stage/licenses"
for f in "$src"/licenses/*.txt; do sed 's/\r*$/\r/' "$f" > "$stage/licenses/${f##*/}"; done
for f in COPYING LICENSES.txt BRAILLE_HOWTO; do sed 's/\r*$/\r/' "$src/$f" > "$stage/${f%.txt}.txt"; done
# the uninstaller removes exactly these files
(cd "$stage" && find . -type f | sed 's|^\./||; s|/|\\|g; s|.*|Delete "$INSTDIR\\&"|'
 echo 'RMDir "$INSTDIR\plugins\lib"'; echo 'RMDir "$INSTDIR\plugins"'; echo 'RMDir "$INSTDIR\docs"'; echo 'RMDir "$INSTDIR\licenses"') > "$out/uninstall-files.nsh"
cd "$out"
makensis -V2 -DSTAGE="$stage" -DOUT="$out/Links-Focus-1.0-64bit-install.exe" "$src/windows/installer.nsi"
ls -la "$out"/*.exe
