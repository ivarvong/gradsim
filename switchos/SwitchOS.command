#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH"
if [ ! -f out/Image ] || [ ! -f out/root.cpio.gz ]; then
    python3 build.py
fi
exec ./run
