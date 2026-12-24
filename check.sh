#!/usr/bin/env bash
# The whole gate: format, lint, tests, WebAssembly build, and bit-equality across targets.
set -euo pipefail
cd "$(dirname "$0")"
# The workspace (Cargo.toml) would build in ./target; keep building where core/ always built, so the paths below hold.
export CARGO_TARGET_DIR="$PWD/core/target"

# Every step that checks a published figure prints a VALIDATION row; the steps keep their full output in out/, and
# scripts/validation.mjs turns the rows into the table /validation serves (web/validation/, docs/validation.md).
mkdir -p out
# End-to-end dual-control exercises with the same WASM and terrain as the page.
if [ "${1:-}" = "--practice" ]; then
  node tools/practice-flight.mjs
  exit 0
fi
# A fast visual pass during cockpit iteration. Also run first on the GPU
# browser gate so a bad seat view fails before long replay and scoring tests.
if [ "${1:-}" = "--dials" ] || [ "${1:-}" = "--browser-hero" ]; then
  python3 -I dial_check.py --renderer both
  if [ "$1" = "--dials" ]; then exit 0; fi
fi
echo "== baked world"
GRADSIM_VALIDATION_ROWS=1 python3 -I bake/verify.py web/world > out/verify.txt || { grep -v "^VALIDATION" out/verify.txt; echo "run bake/bake.py --out web/world"; exit 1; }
grep -v "^VALIDATION" out/verify.txt

echo "== cited documents kept in the repository (docs/sources)"
(cd docs/sources && if command -v sha256sum > /dev/null; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi)

echo "== format and lint"
(cd kernel && cargo fmt --check && cargo clippy --release --all-targets --quiet -- -D warnings)
(cd core && cargo fmt --check && cargo clippy --release --all-targets --quiet -- -D warnings)

echo "== the kernel on its own"
(cd kernel && cargo test --release --quiet -- --nocapture --test-threads=1 2>&1 | tee ../out/kernel-tests.txt | grep -E "^\.*(One orbit|Burn of|Dumped|Torque-free)|^test result: .* [1-9][0-9]* passed|FAILED|panicked")
echo "kernel: $(cat kernel/src/*.rs | grep -cvE '^\s*(//|$)') lines of Rust excluding comments and blanks, one dependency (libm)"

echo "== headless physics tests"
# The validation flights (out/validation/flights/) are written afresh by the tests that fly them.
rm -rf out/validation
(cd core && cargo test --release --quiet -- --nocapture --test-threads=1 2>&1 | tee ../out/core-tests.txt | grep -E "^test result|FAILED|panicked" )

echo "== WebAssembly build"
# The toolchain's and cargo's local paths end up in panic-location strings: name them neutrally (nothing else changes).
# build_core <checkout>: build the core there, print the path of the binary.
build_core() {
  (cd "$1" && remap="--remap-path-prefix=$(rustc --print sysroot)=/rust-toolchain --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/gradsim" &&
   cd core && RUSTFLAGS="$remap" cargo build --profile wasm --lib --target wasm32-unknown-unknown --quiet && echo "$CARGO_TARGET_DIR/wasm32-unknown-unknown/wasm/simcore.wasm")
}
core_wasm="$(build_core "$PWD")"
cp "$core_wasm" web/sim.wasm
ls -l web/sim.wasm | awk '{print "sim.wasm", $5, "bytes"}'
# The build id of the core is a hash of its bytes (web/cores/), so the bytes must not depend on where the checkout is:
# the same sources, copied to another directory of another depth, have to build to the same file.
elsewhere="$(mktemp -d)/a/copy/somewhere/else"
mkdir -p "$elsewhere"
git ls-files -z --cached --others --exclude-standard -- Cargo.toml Cargo.lock rust-toolchain.toml core kernel | tar -cf - --null -T - | tar -xf - -C "$elsewhere"
if cmp -s "$(CARGO_TARGET_DIR="$elsewhere/core/target" build_core "$elsewhere")" web/sim.wasm; then echo "the core builds to the same bytes in another directory (sha256 $(shasum -a 256 web/sim.wasm | cut -c1-16))"
else echo "the core's bytes depend on the directory it is built in: $elsewhere against $PWD"; exit 1; fi
rm -rf "${elsewhere%/a/copy/somewhere/else}"
node scripts/archive-core.mjs

# The node tests load web/sim.wasm and check web/cores/ against it, so they run after the core is built and archived:
# run before, they would test the previous build's binary.
echo "== visual-aid model and host geodesy (node --test)"
mkdir -p out
if node --test --test-reporter=tap test/*.test.mjs > out/node-test.txt 2>&1; then grep -E "^# (tests|pass|fail) " out/node-test.txt; else cat out/node-test.txt; exit 1; fi

echo "== fly in WebAssembly, replay natively"
mkdir -p out
node smoke.mjs web/sim.wasm web/world out/smoke.simlog | tee out/smoke.txt
(cd core && cargo build --release --bin replay --quiet)
echo "native x86-64 replay of the WebAssembly flight: $(core/target/release/replay out/smoke.simlog web/world/*.simtile.bin)"
echo "native x86-64 replay of the Cessna circuit (crosswind, gusts, turbulence, flaps, engine controls): $(core/target/release/replay out/c172-circuit.simlog web/world/*.simtile.bin)"
echo "native x86-64 replay of the SR-71 take-off: $(core/target/release/replay out/sr71-takeoff.simlog web/world/*.simtile.bin)"
echo "native x86-64 replay of the SR-71 cruise and unstart: $(core/target/release/replay out/sr71-cruise.simlog web/world/*.simtile.bin)"

echo "== the checkride's score, native against WebAssembly (docs/checkride.md)"
(cd core && cargo build --release --bin simrun --quiet)
node test/checkride/native.mjs core/target/release/simrun out/checkride web/world/*.simtile.bin
echo "== the validation table (web/validation/validation.json, history.json, flights/)"
node scripts/validation.mjs

if [ "${1:-}" = "--browser" ]; then
  echo "== fly in a headless browser, replay natively"
  python3 -I browser_check.py
  echo "native x86-64 replay of the browser flight: $(core/target/release/replay out/browser.simlog web/world/*.simtile.bin)"
  echo "native x86-64 replay of the browser approach: $(core/target/release/replay out/approach.simlog web/world/*.simtile.bin)"
  echo "native x86-64 replay of the browser flight flown by the Tape autopilot: $(core/target/release/replay out/autopilot-browser.simlog web/world/*.simtile.bin)"
  echo "== the SR-71A in the page (?vehicle=sr71): take-off and Mach 3 with its Tape SAS and autopilot, replay natively"
  python3 -I sr71_browser_check.py
  # The page flies the SR-71 on the layered chain (the region tile and the CONUS coarse tile). Both have to be handed to the replay.
  sr71_tiles=(web/world/*.simtile.bin web/world/conus/conus-180s-*.simtile.bin)
  echo "native x86-64 replay of the browser SR-71 take-off: $(core/target/release/replay out/sr71-browser.simlog "${sr71_tiles[@]}")"
  echo "native x86-64 replay of the browser SR-71 cruise: $(core/target/release/replay out/sr71-browser-cruise.simlog "${sr71_tiles[@]}")"
  echo "== the cockpit at phone and desktop sizes"
  python3 -I cockpit_check.py
  echo "== budgets: work counted per quality tier (budgets.json)"
  python3 -I budget_check.py
  echo "== observer mode: the Moon where the ephemeris puts it, in each region"
  python3 -I observer_check.py
  echo "== the same flight from the text-only packaging used for publishing"
  python3 -I bake/pack_text.py web out/publish > /dev/null
  python3 -I browser_check.py out/publish
  echo "native x86-64 replay: $(core/target/release/replay out/browser.simlog web/world/*.simtile.bin)"
  echo "native x86-64 replay of the approach: $(core/target/release/replay out/approach.simlog web/world/*.simtile.bin)"
fi
if [ "${1:-}" = "--browser-hero" ]; then
  # The same browser gates with the WebGPU renderer (?r=2, gate_renderer.py): the installed Chrome on this machine's GPU.
  # Exit 3 is "passed, with checks the hero renderer does not support yet" (each named on a NOT YET SUPPORTED line): it
  # does not fail this gate; any other non-zero status does. The flights flown under it are replayed natively too.
  hero() { local s=0; python3 -I "$@" --renderer hero || s=$?; [ $s -eq 0 ] || [ $s -eq 3 ] || { echo "$1 --renderer hero: exit $s"; exit 1; }; }
  echo "== hero renderer: fly in a headless browser (WebGPU), replay natively"
  hero browser_check.py
  for f in browser approach autopilot-browser; do echo "native x86-64 replay of the hero-renderer $f flight: $(core/target/release/replay out/hero/$f.simlog web/world/*.simtile.bin)"; done
  echo "== hero renderer: the SR-71A in the page"
  hero sr71_browser_check.py
  sr71_tiles=(web/world/*.simtile.bin web/world/conus/conus-180s-*.simtile.bin)
  for f in sr71-browser sr71-browser-cruise; do echo "native x86-64 replay of the hero-renderer $f flight: $(core/target/release/replay out/hero/$f.simlog "${sr71_tiles[@]}")"; done
  echo "== hero renderer: the cockpit at phone and desktop sizes"
  hero cockpit_check.py
  echo "== hero renderer: the picture itself, at a phone's size on every quality step and at a laptop's (docs/phone-picture.md)"
  hero picture_check.py
  echo "== hero renderer: budgets (budgets.json hero)"
  hero budget_check.py
  echo "== hero renderer: observer mode"
  hero observer_check.py
  echo "== hero renderer: the ship smoke"
  hero ship_smoke.py
fi
if [ -n "${TAPE_DIR:-}" ]; then
  # Optional: extensions written in Tape (github.com/ivarvong/tape), run locally. Needs Node 25 as NODE25.
  NODE25="${NODE25:-node}"
  quiet() { grep -v "ExperimentalWarning\|--trace-warnings" || true; }
  echo "== Tape: the programs, their examples and layout"
  (cd "$TAPE_DIR" && "$NODE25" tape.ts fmt --check "$OLDPWD/tape/recorder.tape" "$OLDPWD/tape/autopilot.tape" 2>&1 | quiet)
  (cd "$TAPE_DIR" && "$NODE25" tape.ts test "$OLDPWD/tape/autopilot.tape" 2>&1 | quiet | tail -1)
  echo "== Tape: the recorder under the fault simulator"
  (cd "$TAPE_DIR" && "$NODE25" tape.ts sim "$OLDPWD/tape/recorder.tape" 2>&1 | quiet | grep "^ok\|wrong\|failed" )
  echo "== Tape: record a flight through the recorder, replay natively"
  "$NODE25" tape/record-flight.ts web/sim.wasm web/world out/recorded.simlog 2>&1 | quiet
  echo "native x86-64 replay of the log read back from the recorder: $(core/target/release/replay out/recorded.simlog web/world/*.simtile.bin)"
  echo "== Tape: fly with the autopilot, replay natively without it"
  "$NODE25" tape/autopilot-flight.ts web/sim.wasm web/world out/autopilot.simlog 2>&1 | quiet
  echo "native x86-64 replay of the autopilot flight: $(core/target/release/replay out/autopilot.simlog web/world/*.simtile.bin)"
  echo "== Tape: the SR-71 SAS and autopilot, its examples, a flight, and a native replay without it"
  (cd "$TAPE_DIR" && "$NODE25" tape.ts fmt --check "$OLDPWD/tape/sr71.tape" 2>&1 | quiet)
  (cd "$TAPE_DIR" && "$NODE25" tape.ts test "$OLDPWD/tape/sr71.tape" 2>&1 | quiet | tail -1)
  "$NODE25" tape/sr71-flight.ts web/sim.wasm web/world out/sr71-flight.simlog 2>&1 | quiet
  echo "native x86-64 replay of the SR-71 flight: $(core/target/release/replay out/sr71-flight.simlog web/world/*.simtile.bin)"
fi
echo "ALL CHECKS PASSED"
