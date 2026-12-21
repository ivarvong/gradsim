# Cockpit acceptance

Start with the pilot's task. Can someone holding the runway in sight read airspeed, establish whether the descent is stable, see the effect of an input, and detect a failed instrument? Repeat from the same saved start with the model in the seat.

## Shared C172 model

Both renderers use the generators in `web/lab/hero/aircraft/c172/`. Change the physical installation there. WebGL batches the seated view in `web/aircraft/c172-batches.js` and uses its own lighting. The pilot sees the same fuselage, windshield, panel, instruments, cabin and moving controls. The wing and gear outside the window still use the WebGL exterior.

`node --test test/flight-startup.test.mjs` verifies the transferred vertex data, indices, artwork function and pose matrices against the C172 builder. In the browser, `sim.facesClear()` traces rays from the design eye to the instruments against the fixed geometry at both detail levels. The pixel checks use a single set of dial locations for both renderers.

## Cabin geometry and shoulder checks

Run `node --test test/c172-cabin.test.mjs` for a direct mesh check. It samples the vent backing, vent throat, door seals and rear posts, tests wing penetration and reversed faces at three detail settings, and checks pilot-seat clearance at the camera height stops.

For visual review run `.venv/bin/python -I cabin_check.py --renderer both`. The script holds the power-off entry, moves the same pilot camera through 12 views and verifies the renderer, pose and 2560 × 1600 render size. Compare `out/cabin/review.jpg` with `out/hero/cabin/review.jpg`. Open the adjacent PNGs at native size to inspect these areas.

- Follow the seal continuously around each pillar. Look for daylight through the jamb, white lines from the folded exterior metal and loose edges over the side glass.
- Check both vent mounts against the headliner. Look through each throat for lining or sky. Check for a wing edge crossing the ceiling.
- Follow the visor rods and overhead console up to their mounts. Check the grille from below.
- Check both shoulder views for clipped upholstery, a continuous post between panes, and belts meeting their buckles.

The script verifies capture conditions. Image review still requires looking at the frames, and paused views do not measure frame pacing.

## Cabin lighting

Run `node --test test/c172-light.test.mjs` to check the local shadows on a flat surface, the same fitting on opposite walls and the actual C172 meshes. A worker projects the fixed fittings onto local height fields. Each field sees only the top surface along its projection axis. The resulting obstruction estimate belongs to the fitting and moves with its assembly. It is an approximation for nearby diffuse shadows. It cannot predict the moving shadow of a yoke. WebGPU combines it with screen-space occlusion and uses a separate sky visibility bake.

Use `.venv/bin/python -I cabin_check.py --lighting --renderer both` before and after a lighting change. Save the first set from `out/cabin-light/` and `out/hero/cabin-light/` before running it again. The cameras use the same paused power-off entry and native 2560 × 1600 targets as the geometry review. The three lighting conditions use UTC on 20 December 2026.

- At 18:54 inspect the vent socket, visor mounts, door pull and instrument recesses. Check for light leaks, false shadows on the lettering and reflections that run across multiple panes.
- At 21:00 compare the forward and right views. Follow the compass shadow on the glare shield and inspect the seat, grip and dash for aliasing.
- At 04:00 check the red overhead flood, shaded instruments, hooded post lights and radio numerals. Inspect the outside view at the same exposure. WebGL and WebGPU use different exposure and colour pipelines.

The lighting check compares two pairs of headliner patches. The patches above the visor edges must retain 25–82% of the nearby open headliner's median display value. On the ASI, altimeter and upper CDI the 95th percentile must exceed the median by at least 75 display levels across all three lighting conditions. These are regression limits for the fixed cameras. Recheck the sampled areas if the model or field of view changes.

To check motion run `.venv/bin/python tools/trace_practice.py power180 runway ils` with the GPU otherwise idle. Retain the JSON even on failure and build the interactive report with `.venv/bin/python tools/flight_report.py out/flights/native/{runway,power180,ils}.json --out out/flights/native/report.html`. The test compares every submitted frame interval against the 60 Hz target. GPU timestamps are sampled asynchronously and passes can overlap. Avoid summing their durations or assigning a late sample to an individual dropped frame.

## During development

Run `./check.sh --dials` in the project Python environment with Chrome, Playwright and Pillow. This also runs first in `./check.sh --browser-hero`. It exercises the C172 analog installation on the local GPU in Chrome at 1440 × 900 CSS pixels, at 1× and 2× device density. It requires the requested renderer to start. The dual pilot holds the aircraft still for matched views, then a live power-off entry exercises the second indicated speed.

Open `out/dials/review.png` for WebGL and `out/hero/dials/review.png` for WebGPU. Each sheet pairs 1× and 2× pixels at their original sizes. From top to bottom the rows show daytime final, the same final at the pacer's 60% setting, night final and the moving downwind entry. The adjacent JSON records actual render scales, measured airspeeds and individual face measurements.

- The test measures luminance across one CSS pixel in each printed ring. It excludes the hub and the bezel. The reference must clear a fixed floor. Reduced rendering and motion must retain at least 84% of reference edge strength. Night allows 65% with an independent minimum contrast. A deliberately blurred image tests the sensitivity of this measurement.
- The test fits a line through the visible airspeed pointer and counterweight. It checks the resulting speed against the indicated value within 2.5 knots, allowing for elapsed simulation time while taking the image. The tolerance belongs to the image measurement. The instrument model has separate numeric tests.
- These are regression thresholds for this installation. Noise can increase edge strength. Inspect the images at actual size for merged numbers, incorrect scales, needle shadows, double edges and illegible flags. A change to the seat or panel requires rechecking sample positions against the projected geometry. Keep the failed frame and explain any change to the thresholds.

## Before shipping a cockpit change

1. Check the entire windscreen and panel together at the normal seat. Repeat with the head turned, zoomed, on a small touch display and after rotating the device. Check for scrolling, clipped controls and overlays crossing the aircraft or runway.
2. Fly a circuit in real time. Watch the pointers and distant lights in motion as the render scale changes. Check frame times, stalls and input response, including the first frame after reset. A paused image cannot establish stability.
3. Fly the instrument exercise in cloud and through breakout. Compare the sign, flag and magnitude of deviations with the receiver on each side of the course and glide path. Check power loss and recovery. Compare the installed indications with the model feed on identical ticks. Verify that enabling observation layers does not change the recorded flight.
4. Run the browser layout, replay and performance checks in `check.sh`. Record the aircraft, installation, device, renderer, weather, URL and observed failures. Give each reproducible defect a test at the earliest layer that can detect it, from a unit check of a mapping through a rendered-pixel check for visual failures.

The desktop gate measures four printed rings and one pointer. It also counts illuminated pixels on both COM/NAV faces and printed markings on the lower CDI. It saves the KJAC weather cockpit to `out/dials/kjac.png` and checks clearance for the airspeed and heading tapes in chase view at 1440 × 900 and 1280 × 720. It cannot establish the readability of every legend or instrument, physical fidelity of the flight model, or performance on other devices. Additional installations need their own geometry and indication checks.

## Practice flights

Run `./check.sh --practice` on Node 24. To repeat one flight, use `node tools/practice-flight.mjs power180`, substituting `runway` or `ils` as needed. Each starts a fresh flight page with a manual frame clock and no graphics. The same page handlers, airframe, terrain, weather, instruments and 120 Hz WebAssembly simulation run as in a browser. The pilot makes decisions ten times per simulated second from the rounded instrument indications, HUD and explicitly enabled training layers. The pilot commands analog yoke and throttle positions, moves the trim rocker to unload sustained elevator input, and leaves the trim wheel alone below 50 ft and in the flare. The analog yoke bypasses keyboard attitude hold. Auto-rudder remains enabled and the autopilot stays off.

- The Westchester circuit must leave the runway, fly each leg, land once and stop. The idle 180 starts abeam the 1,000 ft point. Every throttle sample after the recorded setup must be zero.
- Jackson Hole starts on the simulated 5.5 NM final with the marine-layer preset. It exercises the localizer, indicated glideslope, track and runway geometry. It does not cover procedure entry, the full published approach, decision-making at minima or a missed approach.
- The script checks touchdown position, sink rate, crab, approach warnings, rollout, receiver validity and replay agreement. Limits are engineering regression budgets for these scenarios. All tests use a selected aircraft configuration and repeatable weather. Passing them does not establish real-world handling accuracy or pilot proficiency.

The `.simlog` files under `out/flights` contain the complete wire histories. The JSON files contain the control commands and measured results. Run `python3 tools/watch_practice.py` and open the local address in a foreground tab to fly the commands again with graphics. The page checks the final fingerprint if uninterrupted. The training link restarts the flight with the selected layers. Clicking into the simulator, changing tabs or switching windows can return control to the human. Regenerate the files after changing the core, controls or initial conditions.
