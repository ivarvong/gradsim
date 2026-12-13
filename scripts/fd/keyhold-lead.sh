#!/bin/bash
# The arrow keys' pitch hold (web/pilot.js KEYHOLD.pitch): `lead` and `kRate` measured on the built core.
# Each argument is "lead_deg:kRate_per_deg" (e.g. 3:0.03). For each pair the script sets KEYHOLD and flies:
#   - the held pull at take-off (test/key-takeoff.test.mjs; criterion: nose under 21 degrees);
#   - the key feel (test/keyhold.test.mjs, which must pass unchanged).
# It leaves KEYHOLD at the last pair given, so give the chosen value last.
#   bash scripts/fd/keyhold-lead.sh 3:0.03 4:0.03 5:0.03
cd "$(dirname "$0")/../.."
for pair in "$@"; do
  l=${pair%%:*}; k=${pair##*:}
  sed -i.bak -E "s|lead: [0-9.]+ \* RAD, kAngle: 0.08 / RAD, kRate: [0-9.]+ / RAD|lead: $l * RAD, kAngle: 0.08 / RAD, kRate: $k / RAD|" web/pilot.js && rm -f web/pilot.js.bak
  echo "== lead $l deg, kRate $k per deg"
  node --test --test-reporter=tap test/key-takeoff.test.mjs test/keyhold.test.mjs 2>&1 \
    | grep -E "^not ok|^# (pass|fail)|error:|keys, Arrow(Down|Up) held|the pull held|taps of" | sed 's/"log".*//' | cut -c1-240
done
