#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH"
if [ ! -x target/release/reohm ] || [ ! -f cartridges/vector.wasm ]; then
    ./build
fi
exec python3 -B telemetry/observe.py vector ./target/release/reohm "$@"
