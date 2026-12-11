#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Build dist/PS4Search.pkg on a Linux host (WSL2 Ubuntu works).
#
#   scripts/build.sh            # build, package, verify
#   JOBS=8 scripts/build.sh     # more parallel jobs (needs ~2-3 GB RAM per job)
#   PS4SEARCH_UPDATE_URL=https://.../update.json scripts/build.sh
#                               # enable auto-update (needs keys/update-public.txt)
#   scripts/build.sh --clean-objects   # afterwards, delete the Gecko object trees
#                                      # to reclaim tens of GB (next build is slow)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE="$ROOT/engine"
JOBS="${JOBS:-4}"
CLEAN=0
# Pin Rust for every rustc call. Some vendored Gecko crates ship a
# rust-toolchain.toml asking for "stable"; rustup would otherwise compile them
# with a newer compiler than the 1.99.0 that built the PS4 Rust sysroot.
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.99.0}"
# All LLVM 23 tools under their plain names (llvm-readelf, llvm-objdump, ...);
# the packaging and verification steps call several beyond clang/lld.
[ -d /usr/lib/llvm-23/bin ] && export PATH="/usr/lib/llvm-23/bin:$PATH"
# OrbisFox's host regression tests (run by package-gecko.py) build with -Werror;
# Ubuntu's GCC enables _FORTIFY_SOURCE, whose warn_unused_result on write()
# fails them. Upstream tests with clang.
export HOST_CXX="${HOST_CXX:-clang++}"
for arg in "$@"; do
  case "$arg" in
    --clean-objects) CLEAN=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

case "$(uname -s)" in Linux) ;; *) echo "error: build on Linux/WSL2, not $(uname -s)" >&2; exit 1 ;; esac
case "$ROOT" in /mnt/*) echo "warning: building under /mnt (Windows drive) is very slow; clone into the WSL home directory instead" >&2 ;; esac

free_gb=$(df -Pk "$ROOT" | awk 'NR==2 {print int($4/1048576)}')
echo "==> Free disk at $ROOT: ${free_gb} GB (a lean first build needs roughly 40-60 GB)"
if [ "$free_gb" -lt 45 ]; then
  echo "warning: less than 45 GB free; the build may run out of space" >&2
fi

bash "$ROOT/scripts/bootstrap.sh"

# Host-side checks of PS4Search's own code before the long engine build.
node "$ROOT/tests/ps4search_modules_test.js"
node "$ROOT/tests/ps4search_host_test.js"
node "$ROOT/tests/ps4search_update_test.js"
node "$ROOT/tests/ps4search_eme_test.js"
node "$ROOT/tests/ps4search_ui_test.js"
node "$ROOT/tests/ps4search_downloads_test.js"
node "$ROOT/tests/ps4search_suggest_test.js"
node "$ROOT/tests/ps4search_qr_test.js"
node "$ROOT/tests/ps4search_reader_test.js"

# Auto-update source baked into the package. Without PS4SEARCH_UPDATE_URL the
# build is still fine; the Updates setting then says updates are manual.
VERSION="$(tr -d '[:space:]' < "$ROOT/VERSION")"
UPDATE_URL="${PS4SEARCH_UPDATE_URL:-}" UPDATE_KEY=""
if [ -n "$UPDATE_URL" ]; then
  case "$UPDATE_URL" in https://*) ;; *) echo "error: PS4SEARCH_UPDATE_URL must be an https:// address" >&2; exit 1 ;; esac
  if [ ! -f "$ROOT/keys/update-public.txt" ]; then
    echo "error: keys/update-public.txt is missing; run: node tools/update-signing.js keygen" >&2; exit 1
  fi
  UPDATE_KEY="$(tr -d '[:space:]' < "$ROOT/keys/update-public.txt")"
  echo "==> Auto-update: PS4Search $VERSION checks $UPDATE_URL"
else
  echo "==> Auto-update: no PS4SEARCH_UPDATE_URL set; this build updates manually only"
fi
mkdir -p "$ENGINE/build"
node -e 'process.stdout.write(JSON.stringify({version: process.argv[1], manifestURL: process.argv[2], publicKey: process.argv[3]}) + "\n")' \
  "$VERSION" "$UPDATE_URL" "$UPDATE_KEY" > "$ENGINE/build/ps4search-update-config.json"

cd "$ENGINE"
# The native SDK and two header sets must be fetched first: the engine
# producers verify them but do not download them. Each fetch is hash-pinned
# and a no-op once present.
python3 scripts/fetch-homebrew-sdk.py
python3 scripts/fetch-homebrew-service-headers.py >/dev/null
python3 scripts/fetch-native-font-header.py >/dev/null
# Inputs the homebrew lane expects to find left over from OrbisFox's older
# OpenOrbis lane on a developer machine; on a fresh host they must be created:
#  - the pinned sparse LLVM runtimes checkout (fetch half of build-libcxx.py)
if [ ! -d .deps/llvm-runtimes/.git ]; then
  echo "==> Fetching pinned LLVM runtime sources"
  python3 - <<'EOF'
import runpy
m = runpy.run_path('scripts/build-libcxx.py')
m['SOURCE'].mkdir(parents=True, exist_ok=True)
git = m['git']
git('init', '-q')
git('remote', 'add', 'origin', 'https://github.com/llvm/llvm-project.git')
git('-c', 'protocol.version=2', 'fetch', '--depth=1', '--filter=blob:none', 'origin', m['REVISION'])
git('sparse-checkout', 'init', '--cone')
git('sparse-checkout', 'set', *m['DIRECTORIES'])
git('checkout', '--detach', m['REVISION'])
EOF
fi
#  - the pinned sparse SpiderMonkey checkout (fetch half of configure-gecko.py);
#    package-gecko.py's test-javascript.py builds a host JS shell from it
if [ ! -d .deps/gecko/.git ]; then
  echo "==> Fetching pinned SpiderMonkey sources"
  python3 - <<'EOF'
import runpy, subprocess
m = runpy.run_path('scripts/configure-gecko.py')
src, rev, git = m['SOURCE'], m['REVISION'], m['git']
src.mkdir(parents=True, exist_ok=True)
git('init', '-q')
git('remote', 'add', 'origin', 'https://github.com/mozilla-firefox/firefox.git')
git('-c', 'protocol.version=2', 'fetch', '--depth=1', '--filter=blob:none', 'origin', rev)
git('sparse-checkout', 'init', '--cone')
files = subprocess.check_output(['git', '-C', str(src), 'ls-tree', '-r', '--name-only', rev], text=True).splitlines()
crates = sorted({n.rsplit('/', 1)[0] for n in files if n.endswith('/Cargo.toml') and not n.startswith('third_party/rust/')})
git('sparse-checkout', 'set', *m['DIRECTORIES'], 'xpcom/ds', *crates)
git('checkout', '--detach', rev)
EOF
fi
export ORBISFOX_HOST_JOBS="$JOBS"
#  - host tools: nasm (media codecs) and cbindgen 0.29.4 (Gecko configure)
[ -x .deps/host-tools/bin/nasm ] || python3 scripts/bootstrap-nasm.py
[ -x .deps/host-tools/bin/cbindgen ] || cargo install cbindgen --version 0.29.4 --locked --root .deps/host-tools
#  - OpenOrbis v0.5.3 tools (PkgTool.Core, create-gp4) used to assemble and
#    validate the .pkg; hash-pinned download into .deps/OpenOrbis
[ -x .deps/OpenOrbis/PS4Toolchain/bin/linux/PkgTool.Core ] || bash scripts/bootstrap-sdk.sh
#  - the old-lane private libc++ install, whose headers package-gecko.py's
#    C++ guard test compiles against. If clang-tidy dev files are installed,
#    libc++'s test-only clang-tidy plugin fails to build: retry with tests off.
if [ ! -f .deps/libcxx-orbis/include/c++/v1/__config_site ]; then
  if ! ORBISFOX_JOBS="$JOBS" python3 scripts/build-libcxx.py; then
    cmake -S .deps/llvm-runtimes/runtimes -B build/libcxx-orbis -DLIBCXX_INCLUDE_TESTS=OFF \
      -DLIBCXXABI_INCLUDE_TESTS=OFF -DLIBUNWIND_INCLUDE_TESTS=OFF -DLIBCXX_INCLUDE_BENCHMARKS=OFF >/dev/null
    ORBISFOX_JOBS="$JOBS" python3 scripts/build-libcxx.py
  fi
fi
#  - the old-lane Rust sysroot sources; a host test checks that native-SDK
#    patching leaves them untouched, so they must exist
[ -d .deps/rust-sysroot ] || python3 scripts/bootstrap-rust.py
#  - the patched native Rust sysroot, which build-homebrew-rust.py only verifies
[ -d .deps/rust-homebrew-sysroot ] || python3 scripts/bootstrap-homebrew-rust.py
# Optional compiler cache, turned on by PS4SEARCH_COMPILER_CACHE=<dir> (the
# GitHub Actions build keeps that directory between runs). ccache serves the
# PS4 C/C++ compiles and host clang (as "clang"/"clang++" ahead on PATH),
# sccache the PS4 Rust compiles. A rebuild after a small change then reuses
# almost every object instead of recompiling the engine.
CACHE_ENV=()
if [ -n "${PS4SEARCH_COMPILER_CACHE:-}" ] && command -v ccache >/dev/null; then
  mkdir -p "$PS4SEARCH_COMPILER_CACHE/ccache" "$ENGINE/build/ccache-bin"
  ln -sf "$(command -v ccache)" "$ENGINE/build/ccache-bin/clang"
  ln -sf "$(command -v ccache)" "$ENGINE/build/ccache-bin/clang++"
  # The SDK is unpacked fresh on each runner (new file times) and clang 23
  # comes from nightly packages, so identify the compiler by its version.
  export CCACHE_DIR="$PS4SEARCH_COMPILER_CACHE/ccache" CCACHE_MAXSIZE="${CCACHE_MAXSIZE:-5G}" \
    CCACHE_COMPILERCHECK='%compiler% -dumpversion' \
    CCACHE_SLOPPINESS=include_file_mtime,include_file_ctime,time_macros
  ccache -z >/dev/null
  CACHE_ENV+=(PS4SEARCH_CCACHE="$(command -v ccache)" PATH="$ENGINE/build/ccache-bin:$PATH")
  if command -v sccache >/dev/null; then
    export SCCACHE_DIR="$PS4SEARCH_COMPILER_CACHE/sccache" SCCACHE_CACHE_SIZE="${SCCACHE_CACHE_SIZE:-3G}" \
      SCCACHE_IDLE_TIMEOUT=0
    sccache --start-server >/dev/null 2>&1 || true
    sccache -z >/dev/null 2>&1 || true
    CACHE_ENV+=(PS4SEARCH_RUSTC_WRAPPER="$(command -v sccache)")
  fi
  echo "==> Compiler cache: $PS4SEARCH_COMPILER_CACHE ($(du -sh "$PS4SEARCH_COMPILER_CACHE" | cut -f1) restored)"
fi
cache_stats() {
  [ "${#CACHE_ENV[@]}" -gt 0 ] || return 0
  echo "==> Compiler cache statistics ($1)"
  ccache -s || true
  command -v sccache >/dev/null && { sccache -s || true; }
}
# Release lane only: no debug/sanitizer lanes. The producers fetch the pinned
# Gecko, Rust, LLVM runtime and FFmpeg sources themselves. Each producer
# verifies the pinned SDK itself, so its compiler calls need not re-check it.
env PS4SEARCH_SDK_VERIFIED=1 "${CACHE_ENV[@]}" \
  python3 scripts/build-gecko-app.py --sdk homebrew --portable-baseline --jobs "$JOBS"
cache_stats engine
env "${CACHE_ENV[@]}" python3 scripts/package-gecko.py --sdk homebrew --resource-format omni
cache_stats package
python3 scripts/verify-gecko-package.py --sdk homebrew

mkdir -p "$ROOT/dist"
cp -f "$ENGINE/dist/gecko-homebrew/PS4Search.pkg" "$ROOT/dist/PS4Search.pkg"
sha256sum "$ROOT/dist/PS4Search.pkg" | tee "$ROOT/dist/PS4Search.pkg.sha256"
echo "==> Built $ROOT/dist/PS4Search.pkg ($(du -h "$ROOT/dist/PS4Search.pkg" | cut -f1))"

if [ "$CLEAN" = 1 ]; then
  # The finished package is already copied to dist/. Remove the Gecko object
  # trees (the bulk of the disk use); pinned downloads in engine/.deps stay,
  # so the next build recompiles but does not re-download.
  echo "==> Removing Gecko object trees to reclaim disk"
  du -sh "$ENGINE/build/gecko-layout" "$ENGINE/build/gecko-spidermonkey" 2>/dev/null || true
  rm -rf "$ENGINE/build/gecko-layout" "$ENGINE/build/gecko-spidermonkey"
fi
