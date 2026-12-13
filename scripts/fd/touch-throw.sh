#!/bin/bash
# The touch stick's pitch throw and relax time (web/pilot.js HAND), measured on the built core: each argument is
# "throw:centre" (e.g. 0.62:1.0). For each pair the script sets HAND, flies test/flight-page-touch.test.mjs, and prints
# what fails. It leaves HAND at the last pair given, so give the chosen value last.
#   bash scripts/fd/touch-throw.sh 0.70:1.0 0.65:1.0 0.62:1.0
cd "$(dirname "$0")/../.."
for pair in "$@"; do
  t=${pair%%:*}; c=${pair##*:}
  sed -i.bak -E "s/throw: \{ pitch: [^,]*, roll: 1 \}, centre: \{ pitch: [^}]* \}/throw: { pitch: $t, roll: 1 }, centre: { pitch: $c }/" web/pilot.js && rm -f web/pilot.js.bak
  echo "== throw $t, centre $c"
  node --test --test-reporter=tap test/flight-page-touch.test.mjs 2>&1 | grep -E "^not ok|^# (pass|fail)|error:" | cut -c1-230
done
