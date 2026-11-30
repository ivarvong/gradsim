#!/usr/bin/env bash
# Vendor the browser entry point of @ephem/core (github.com/ivarvong/ephem, MIT) at a pinned commit.
# Output: web/vendor/ephem-core.js (one ES module) and its licence. Needs git, node and esbuild.
set -euo pipefail
COMMIT=af31284b53f9a471ceda8ffa8bb68bd712ce2fdf
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../web/vendor"
SRC="$(mktemp -d)"
trap 'rm -rf "$SRC"' EXIT
git clone -q https://github.com/ivarvong/ephem "$SRC/ephem"
git -C "$SRC/ephem" checkout -q "$COMMIT"
mkdir -p "$OUT"
"${ESBUILD:-esbuild}" "$SRC/ephem/packages/core/src/browser.ts" --bundle --format=esm --target=es2022 --log-level=warning \
  --banner:js="// @ephem/core browser entry, vendored unmodified from github.com/ivarvong/ephem at $COMMIT.
// MIT License, Copyright (c) 2026 Ivar Vong. See ephem-LICENSE.txt. Regenerate with bake/vendor_ephem.sh; do not edit." \
  --outfile="$OUT/ephem-core.js"
# esbuild names each module by its path from here, which includes the temporary clone; keep only the repository path.
perl -pi -e 's{^// (?:\.\./)*\S*?/ephem/packages/}{// ephem/packages/}' "$OUT/ephem-core.js"
cp "$SRC/ephem/LICENSE" "$OUT/ephem-LICENSE.txt"
echo "vendored @ephem/core at ${COMMIT:0:12}: $(wc -c < "$OUT/ephem-core.js") bytes"
