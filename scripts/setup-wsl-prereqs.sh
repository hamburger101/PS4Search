#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Install build prerequisites inside WSL2 Ubuntu 24.04 (run once, needs sudo).
# OrbisFox was tested with clang/lld 23.1.1 and Rust 1.99.0; other versions
# are not certified by upstream.
set -euo pipefail

sudo apt-get update
sudo apt-get install -y build-essential git python3 python3-pip python3-pil make curl unzip \
  tar xz-utils cmake ninja-build pkg-config m4 autoconf automake libtool yasm nasm ccache ffmpeg \
  libgtk-3-dev libdbus-glib-1-dev libpulse-dev libx11-xcb-dev libxt-dev wget gnupg lsb-release ca-certificates

# Node 22 LTS: PS4Search's tests need the WebCrypto global (Ed25519, AES-CTR);
# Ubuntu 24.04's Node 18 lacks it.
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; then
  sudo apt-get remove -y npm >/dev/null 2>&1 || true
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

# clang/lld 23 from the official LLVM apt repository.
if ! command -v clang-23 >/dev/null 2>&1; then
  wget -qO /tmp/llvm.sh https://apt.llvm.org/llvm.sh
  chmod +x /tmp/llvm.sh
  sudo /tmp/llvm.sh 23 all
fi
for tool in clang clang++ lld ld.lld llvm-ar llvm-nm llvm-objcopy llvm-ranlib llvm-strip; do
  [ -e "/usr/bin/$tool-23" ] && sudo update-alternatives --install "/usr/bin/$tool" "$tool" "/usr/bin/$tool-23" 100 >/dev/null
done

# Rust 1.99.0 (pinned by OrbisFox's producers).
if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain 1.99.0 --profile minimal
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
fi
rustup toolchain install 1.99.0 --profile minimal --component rust-src --component rustfmt
rustup default 1.99.0

# OpenOrbis PkgTool.Core (packages the .pkg) is a .NET Core 3.0 app that can
# only load OpenSSL 1.1/1.0; Ubuntu 24.04 ships 3.x. Install the single
# libssl1.1 package from Ubuntu 20.04's security pocket, via a temporary
# sources list so the system's apt configuration is not changed.
if [ ! -e /usr/lib/x86_64-linux-gnu/libssl.so.1.1 ]; then
  focal=$(mktemp -d); mkdir -p "$focal/lists/partial"
  echo "deb http://security.ubuntu.com/ubuntu focal-security main" > "$focal/sources.list"
  apt_focal=(-o Dir::Etc::sourcelist="$focal/sources.list" -o Dir::Etc::sourceparts=- -o Dir::State::Lists="$focal/lists" -o APT::Get::List-Cleanup=0)
  sudo apt-get "${apt_focal[@]}" update -qq
  (cd "$focal" && apt-get "${apt_focal[@]}" download libssl1.1)
  sudo dpkg -i "$focal"/libssl1.1_*.deb
  rm -rf "$focal"
fi

# Keep Windows tools (devkitPro/MSYS2 automake, Windows Python...) out of the
# Linux build: WSL otherwise appends the Windows PATH. Takes effect after
# `wsl --shutdown` (or the next WSL start).
if [ -n "${WSL_DISTRO_NAME:-}" ] && ! grep -q '^appendWindowsPath' /etc/wsl.conf 2>/dev/null; then
  printf '\n[interop]\nappendWindowsPath=false\n' | sudo tee -a /etc/wsl.conf >/dev/null
fi

# ccache keeps rebuilds fast without keeping debug objects around.
ccache --max-size=15G
echo "Done. Clone PS4Search into your WSL home (not /mnt/c) and run scripts/build.sh"
