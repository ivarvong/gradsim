#!/bin/bash
# The scripted keyboard pilot's glide-path tracking (test/keypilot.mjs `glide`), measured on the built core.
# Each argument is "P:I:pitch": the path-angle gain (per unit of PAPI error), the integral rate (per second), and the
# pitch loop's gain on the flight-path error (uPitch = pitch x (wanted - flown) - 0.5 q). For each triple the script
# sets them and flies test/circuit.test.mjs (auto-rudder on and off). The criterion is the real PAPI requirement: the
# last mile between 2 deg 50' and 3 deg 10' (2.833 to 3.167), two white and two red.
# It leaves the pilot at the last triple given, so give the chosen value last.
#   bash scripts/fd/keypilot-glide.sh 5:0.05:2.2 7:0.15:2.2
cd "$(dirname "$0")/../.."
for t in "$@"; do
  IFS=: read -r p i k <<< "$t"
  sed -i.bak -E \
    -e "s|st.glideI = clamp\(\(st.glideI \?\? 0\) \+ [0-9.]+ \* \(angle|st.glideI = clamp((st.glideI ?? 0) + $i * (angle|" \
    -e "s|return clamp\(-3 \* DEG - [0-9.]+ \* \(angle - 3 \* DEG\)|return clamp(-3 * DEG - $p * (angle - 3 * DEG)|" \
    -e "s|if \(fpaWant !== null\) uPitch = [0-9.]+ \* \(fpaWant - fpa\)|if (fpaWant !== null) uPitch = $k * (fpaWant - fpa)|" \
    test/keypilot.mjs && rm -f test/keypilot.mjs.bak
  echo "== P $p, I $i, pitch $k"
  node --test --test-reporter=tap test/circuit.test.mjs 2>&1 | grep -E "^not ok|^# (pass|fail)|error:|pathAngle" | sed -E 's/.*"pathAngle":(\[[^]]*\]).*/  path \1/' | cut -c1-200
done
