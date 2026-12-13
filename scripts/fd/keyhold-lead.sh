#!/bin/bash
# The arrow keys' pitch hold (web/pilot.js KEYHOLD.pitch), measured on the built core: `lead`, `kRate` and `bleed`.
# `bleed` is the time constant on which the ground-learnt integral bleeds after lift-off under a held key.
# Each argument is "lead_deg:kRate_per_deg:bleed_s" (e.g. 3:0.03:1.0). For each triple the script sets KEYHOLD and:
#   - flies the held pull at take-off (test/key-takeoff.test.mjs; criterion: the nose under 21 degrees);
#   - flies the key feel (test/keyhold.test.mjs and test/pilot.test.mjs, which must pass unchanged);
#   - prints the yoke every 3 frames across lift-off on the held pull (scripts/feel/takeoff.mjs), to show the bleed
#     makes no step.
# It leaves KEYHOLD at the last triple given, so give the chosen value last.
#   bash scripts/fd/keyhold-lead.sh 3:0.03:1e9 3:0.03:1.0
cd "$(dirname "$0")/../.."
for t in "$@"; do
  IFS=: read -r l k b <<< "$t"
  sed -i.bak -E \
    -e "s|lead: [0-9.]+ \* RAD, kAngle: 0.08 / RAD, kRate: [0-9.]+ / RAD|lead: $l * RAD, kAngle: 0.08 / RAD, kRate: $k / RAD|" \
    -e "s|groundPower: 0.5, bleed: [0-9.e]+ \}|groundPower: 0.5, bleed: $b }|" web/pilot.js && rm -f web/pilot.js.bak
  echo "== lead $l deg, kRate $k per deg, bleed $b s"
  node --test --test-reporter=tap test/key-takeoff.test.mjs test/keyhold.test.mjs test/pilot.test.mjs 2>&1 \
    | grep -E "^not ok|^# (pass|fail)|error:|keys, Arrow(Down|Up) held|the pull held|taps of" | sed 's/"log".*//' | cut -c1-240
  echo "  yoke across lift-off (s, ground or air, yoke):"
  EVERY=3 VERBOSE=1 node scripts/feel/takeoff.mjs hold 2>&1 | grep -E "^ *(19\.[5-9]|20\.[0-4]) kias" \
    | sed -E 's/^ *([0-9.]+) .*(GND|air) yoke ([-0-9.]+).*/\1 \2 \3/' | paste - - - - - - | sed 's/^/    /'
done
