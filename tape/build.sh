#!/usr/bin/env bash
# Build the Tape autopilots (C172, SR-71) that the tests hold the programs in programs/ to, and Tape's own host, bundled.
# Needs TAPE_DIR (a checkout of github.com/ivarvong/tape), NODE25 (Node 25 or newer) and ESBUILD.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${TAPE_DIR:?set TAPE_DIR to a Tape checkout}"
NODE25="${NODE25:-node}"; ESBUILD="${ESBUILD:-esbuild}"
COMMIT="$(git -C "$TAPE_DIR" rev-parse HEAD)"
mkdir -p "$HERE/../test/fixtures/tape"
"$NODE25" "$HERE/compile.ts" "$HERE/autopilot.tape" "$HERE/../test/fixtures/tape/autopilot.wasm" 2>&1 | grep -v "ExperimentalWarning\|--trace-warnings" || true
"$NODE25" "$HERE/compile.ts" "$HERE/sr71.tape" "$HERE/../test/fixtures/tape/sr71.wasm" 2>&1 | grep -v "ExperimentalWarning\|--trace-warnings" || true
"$ESBUILD" "$HERE/browser-entry.ts" --bundle --format=esm --target=es2022 --platform=browser --log-level=warning \
  --alias:TAPE="$TAPE_DIR" \
  --banner:js="// Tape's host (instantiate and the method list), bundled unmodified from github.com/ivarvong/tape at $COMMIT.
// See tape-LICENSE.txt. Regenerate with tape/build.sh; do not edit." \
  --outfile="$HERE/../test/fixtures/tape/tape-host.js"
# esbuild names each module by its path from here, which includes the local Tape checkout; name it from the repository.
TAPE_REL="$(python3 -c 'import os,sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))' "$TAPE_DIR" "$PWD")"
TAPE_REL="$TAPE_REL" perl -pi -e 's{^// \Q$ENV{TAPE_REL}\E/}{// tape/}' "$HERE/../test/fixtures/tape/tape-host.js"
cp "$TAPE_DIR/LICENSE" "$HERE/../test/fixtures/tape/tape-LICENSE.txt"
echo "tape host for browsers: $(wc -c < "$HERE/../test/fixtures/tape/tape-host.js") bytes, from Tape ${COMMIT:0:12}"
