#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH"
if [ ! -x target/release/reohm ] || [ ! -f cartridges/apollo.wasm ]; then
    ./build
fi
exec python3 -B telemetry/observe.py apollo ./target/release/reohm cartridges/apollo.wasm "$@"
