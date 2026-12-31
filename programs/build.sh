#!/usr/bin/env bash
# Build programs written in Rust to WebAssembly, with the repository's own compiler and nothing else.
#   programs/build.sh                      every program here, into programs/out/, and the ones the page ships into web/programs/
#   programs/build.sh my_program.rs ...    just these, each beside its source
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
one() { # <source> <out>
  # The compiler's own path would end up in the panic strings: name it neutrally, so the bytes don't depend on the machine.
  (cd "$(dirname "$1")" && rustc +1.96.1 --edition 2024 --target wasm32-unknown-unknown --crate-type cdylib -C opt-level=s -C lto=fat -C panic=abort -C strip=symbols \
    --remap-path-prefix="$(rustc +1.96.1 --print sysroot)=/rust" "$(basename "$1")" -o "$2")
  echo "$(basename "$1"): $(wc -c < "$2") bytes"
}
if [ $# -gt 0 ]; then
  for f in "$@"; do [ -e "$f" ] || { echo "there is no $f" >&2; exit 1; }; [ -e "$(dirname "$f")/gradsim.rs" ] || cp "$here/gradsim.rs" "$(dirname "$f")/"; one "$f" "$(cd "$(dirname "$f")" && pwd)/$(basename "$f" .rs).wasm"; done
  exit 0
fi
mkdir -p "$here/out"
for f in "$here"/*.rs; do [ "$(basename "$f")" = gradsim.rs ] || one "$f" "$here/out/$(basename "$f" .rs).wasm"; done
for shipped in autopilot sr71 pfd approach tower; do if [ -e "$here/out/$shipped.wasm" ]; then install -m 644 "$here/out/$shipped.wasm" "$here/../web/programs/$shipped.wasm"; fi; done
