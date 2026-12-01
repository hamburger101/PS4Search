#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Send dist/PS4Search.pkg to your console's FTP server (e.g. GoldHEN FTP on
# port 2121), into /data/pkg/. This only transfers the file: install it on the
# PS4 yourself with GoldHEN's Package Installer (or your usual installer).
#
#   scripts/deploy.sh 192.168.1.50 [port]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST="${1:?usage: scripts/deploy.sh <console-ip> [port]}"
PORT="${2:-2121}"
cd "$ROOT/engine"
python3 scripts/deploy-console.py --sdk homebrew --host "$HOST" --port "$PORT"
