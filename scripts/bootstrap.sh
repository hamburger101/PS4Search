#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Fetch the pinned OrbisFox engine into ./engine and apply the PS4Search patch.
# Safe to re-run: an already-patched checkout is left as it is.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE="$ROOT/engine"
UPSTREAM="https://github.com/Wkrotik/OrbisFox.git"
PIN="e257fdf88236e6e99f0f8b32b005aa712b72f96f"   # OrbisFox v0.69-alpha
PATCH="$ROOT/patches/0001-ps4search.patch"

if [ ! -d "$ENGINE/.git" ]; then
  echo "==> Cloning OrbisFox $PIN"
  git init -q "$ENGINE"
  git -C "$ENGINE" remote add origin "$UPSTREAM"
  git -C "$ENGINE" fetch --depth 1 origin "$PIN"
  git -C "$ENGINE" -c advice.detachedHead=false checkout -q FETCH_HEAD
  git -C "$ENGINE" checkout -q -b ps4search
fi

head="$(git -C "$ENGINE" rev-parse HEAD)"
if [ "$head" != "$PIN" ]; then
  echo "error: engine/ is at $head, expected OrbisFox $PIN" >&2
  exit 1
fi

# A copy of the last patch applied is kept in engine/.git, so a newer patch
# (pulled or edited on Windows) can replace it without re-cloning the engine
# or discarding the compiled objects under engine/build and engine/.deps.
APPLIED="$ENGINE/.git/ps4search-applied.patch"
if git -C "$ENGINE" apply --check --reverse --binary "$PATCH" 2>/dev/null; then
  echo "==> PS4Search patch already applied"
else
  if ! git -C "$ENGINE" apply --check --binary "$PATCH" 2>/dev/null &&
     [ -f "$APPLIED" ] && git -C "$ENGINE" apply --check --reverse --binary "$APPLIED" 2>/dev/null; then
    echo "==> Removing the previously applied PS4Search patch"
    git -C "$ENGINE" apply --reverse --binary "$APPLIED"
  fi
  echo "==> Applying PS4Search patch"
  git -C "$ENGINE" apply --binary --whitespace=nowarn "$PATCH"
fi
cp -f "$PATCH" "$APPLIED"
echo "==> engine/ ready (OrbisFox $PIN + PS4Search)"
