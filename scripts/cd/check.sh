#!/usr/bin/env bash
# One part of the gate, for a computer without a graphics chip (.github/workflows/release.yml runs the parts side by side).
# ./check.sh is the whole gate on one computer; a step that changes there changes here.
#   scripts/cd/check.sh world|kernel|core|core-bytes|programs|pages|replays|graphics|site
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_TARGET_DIR="$PWD/core/target"
mkdir -p out
clean() { git diff --exit-code --stat -- "$@" || { echo "$1 is not what its sources build: commit the new one"; exit 1; }; [ -z "$(git ls-files --others --exclude-standard -- "$@")" ] || { echo "$1 has a file that is not committed"; exit 1; }; }
case "${1:?which part}" in
  world)      # the baked world against its manifest, and the cited documents
    python3 -I bake/verify.py web/world
    (cd docs/sources && sha256sum --quiet -c SHA256SUMS) && echo "docs/sources: every file as recorded" ;;
  kernel)
    cd kernel; cargo fmt --check; cargo clippy --release --all-targets --quiet -- -D warnings; cargo test --release --quiet ;;
  core)
    cd core; cargo fmt --check; cargo clippy --release --all-targets --quiet -- -D warnings; cargo test --release --quiet ;;
  core-bytes) # web/sim.wasm is what core/ builds, on x86-64 Linux: a Mac builds the same code to other bytes (docs/cd.md).
    remap="--remap-path-prefix=$(rustc --print sysroot)=/rust-toolchain --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/gradsim"
    (cd core && RUSTFLAGS="$remap" cargo build --profile wasm --lib --target wasm32-unknown-unknown --quiet)
    cmp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/wasm/simcore.wasm" web/sim.wasm || { echo "web/sim.wasm is not what core/ builds"; exit 1; }
    node scripts/archive-core.mjs; clean web/cores; echo "web/sim.wasm is what core/ builds, and it is archived" ;;
  programs)
    node programs/sdk.mjs > /dev/null; programs/build.sh; clean web/programs programs; echo "web/programs is what programs/ builds" ;;
  pages)
    node --test --test-reporter=tap test/*.test.mjs > out/node-test.txt 2>&1 || { grep -A30 "^not ok" out/node-test.txt; grep -E "^# (tests|pass|fail) " out/node-test.txt; exit 1; }
    grep -E "^# (tests|pass|fail) " out/node-test.txt ;;
  replays)    # flown in WebAssembly, replayed natively, to the bit
    node smoke.mjs web/sim.wasm web/world out/smoke.simlog
    (cd core && cargo build --release --bin replay --bin simrun --quiet)
    for f in smoke c172-circuit sr71-takeoff sr71-cruise; do said="$(core/target/release/replay "out/$f.simlog" web/world/*.simtile.bin)"; echo "$f: $said"; [[ "$said" == *" MATCH"* ]] || exit 1; done
    node test/checkride/native.mjs core/target/release/simrun out/checkride web/world/*.simtile.bin ;;
  graphics)   # needs GPU_NODE (scripts/webgpu-node/host.mjs) and Mesa's software chip
    for a in "memory c172 phone" "memory sr71 phone" "memory c172 laptop" "memory sr71 laptop" "picture c172 phone" "picture c172 laptop" "picture sr71 laptop"; do node --expose-gc scripts/cd/graphics.mjs $a | grep -E "^(memory|picture|FAULT) "; done ;;
  site)       # .cloudflare/output/v1, and what Cloudflare's own command line says of it without an account
    node scripts/build.mjs; npx --no-install cf workers versions create --prebuilt --dry-run ;;
  *) echo "no part called $1"; exit 2 ;;
esac
