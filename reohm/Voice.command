#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH"
if [ ! -x out/voice/voice-mac ] || [ ! -f out/voice/offline/encoder.int8.onnx ]; then
    python3 voice/setup.py 600
    voice/build
fi
exec python3 -B telemetry/observe.py voice voice/run 600 --demo
