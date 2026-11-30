#!/usr/bin/env bash
# Build what the page needs to run a Tape tool: the compiled programs (C172 autopilot, SR-71 SAS and autopilot) and Tape's own host, bundled for browsers.
# Needs TAPE_DIR (a checkout of github.com/ivarvong/tape), NODE25 (Node 25 or newer) and ESBUILD.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${TAPE_DIR:?set TAPE_DIR to a Tape checkout}"
NODE25="${NODE25:-node}"; ESBUILD="${ESBUILD:-esbuild}"
COMMIT="$(git -C "$TAPE_DIR" rev-parse HEAD)"
mkdir -p "$HERE/../web/ext" "$HERE/../web/vendor"
"$NODE25" "$HERE/compile.ts" "$HERE/autopilot.tape" "$HERE/../web/ext/autopilot.wasm" 2>&1 | grep -v "ExperimentalWarning\|--trace-warnings" || true
"$NODE25" "$HERE/compile.ts" "$HERE/sr71.tape" "$HERE/../web/ext/sr71.wasm" 2>&1 | grep -v "ExperimentalWarning\|--trace-warnings" || true
"$ESBUILD" "$HERE/browser-entry.ts" --bundle --format=esm --target=es2022 --platform=browser --log-level=warning \
  --alias:TAPE="$TAPE_DIR" \
  --banner:js="// Tape's host (instantiate and the method list), bundled unmodified from github.com/ivarvong/tape at $COMMIT.
// See tape-LICENSE.txt. Regenerate with tape/build.sh; do not edit." \
  --outfile="$HERE/../web/vendor/tape-host.js"
# esbuild names each module by its path from here, which includes the local Tape checkout; name it from the repository.
TAPE_REL="$(python3 -c 'import os,sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))' "$TAPE_DIR" "$PWD")"
TAPE_REL="$TAPE_REL" perl -pi -e 's{^// \Q$ENV{TAPE_REL}\E/}{// tape/}' "$HERE/../web/vendor/tape-host.js"
cp "$TAPE_DIR/LICENSE" "$HERE/../web/vendor/tape-LICENSE.txt"
echo "tape host for browsers: $(wc -c < "$HERE/../web/vendor/tape-host.js") bytes, from Tape ${COMMIT:0:12}"
