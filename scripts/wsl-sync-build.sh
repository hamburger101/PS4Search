#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Called by build-windows.ps1 inside WSL: copy PS4Search's own files from the
# Windows folder into the Linux build copy (~/PS4Search by default), then run
# scripts/build.sh there. engine/ and dist/ in the build copy are left alone,
# so compiled objects survive and rebuilds take minutes, not hours.
#
#   bash scripts/wsl-sync-build.sh /mnt/c/Users/<you>/Desktop/PS4Search [build.sh options]
set -euo pipefail

SRC="${1:?usage: wsl-sync-build.sh <windows project path as /mnt/...> [build.sh options]}"
shift
DEST="${PS4SEARCH_BUILD_DIR:-$HOME/PS4Search}"
LOG="${PS4SEARCH_BUILD_LOG:-$HOME/ps4search-build.log}"
[ -f "$SRC/scripts/build.sh" ] || { echo "error: $SRC is not a PS4Search folder" >&2; exit 1; }
# rustup's PATH setup normally comes from a login shell. This script is run
# without -l, because Ubuntu's ~/.bash_logout turns a login shell's exit
# status into 1 and would make every build look failed.
# shellcheck disable=SC1091
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

# Tools installed by setup-wsl-prereqs.sh; run it once if any are missing.
if ! command -v cargo >/dev/null || ! command -v clang-23 >/dev/null ||
   ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null ||
   [ ! -e /usr/lib/x86_64-linux-gnu/libssl.so.1.1 ]; then
  echo "==> Installing build prerequisites (first run; needs sudo)"
  bash "$SRC/scripts/setup-wsl-prereqs.sh"
  # shellcheck disable=SC1091
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
fi

echo "==> Syncing $SRC -> $DEST"
mkdir -p "$DEST"
tar -C "$SRC" --exclude=./engine --exclude=./dist --exclude=./.git --exclude=./.claude \
  --exclude='./keys/*.pem' -cf - . | tar -C "$DEST" -xf -
# Windows checkouts may lack the executable bit; build.sh runs bootstrap.sh directly.
chmod +x "$DEST"/scripts/*.sh

cd "$DEST"
echo "==> Building (log: $LOG)"
set +e
JOBS="${JOBS:-8}" bash scripts/build.sh "$@" > "$LOG" 2>&1
code=$?
set -e
tail -25 "$LOG"
echo "build exit $code"
mkdir -p "$SRC/dist"
cp -f "$LOG" "$SRC/dist/build.log" || true
if [ "$code" = 0 ]; then
  cp -f dist/PS4Search.pkg dist/PS4Search.pkg.sha256 "$SRC/dist/"
  echo "==> Copied PS4Search.pkg to $SRC/dist"
fi
exit "$code"
