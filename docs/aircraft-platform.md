# Aircraft and avionics platform

## Decision

Keep one deterministic simulation kernel. Give each aircraft variant its own flight dynamics, systems and data package. Select an explicit cockpit installation for that variant. An installation connects equipment, mounting geometry, electrical feeds, sensor sources, alert priorities and crew stations. A reusable avionics suite owns its behavior. The airframe owns the installation.

For example, a G1000 implementation should be reusable across compatible installations. Each installation needs its own engine channels, ranges, red lines, sensor wiring, autopilot interfaces and physical controls. A particular Cessna variant needs its own evidence before we claim that combination exists. A screenshot of a display establishes only appearance.

## What works today

| Boundary | Implementation | Remaining coupling |
| --- | --- | --- |
| Dynamics | The kernel integrates motion. Rust sessions select a typed C172 or SR-71 state, controls and forces. The host buffer grows at compile time with the widest registered layout. | Session creation, snapshots, logs and restore still have aircraft-specific branches. The order of existing vehicle and control IDs matters for compatibility. |
| Selection | The Worker and browser use `web/aircraft/fleet.js`. Flight URLs accept `vehicle` and `installation`. Explicit mismatches fail. | One installation and one controllable station per aircraft. The ID travels in a URL, outside the saved core state. |
| Controls | `web/aircraft/runtime.js` binds named actions and validates the ordered control schema before flight. Both pilots enter the flight page's input path. | Keyboard aliases still sit underneath named commands. Cessna engine controls and the SR-71 law have different positional arrays. The page still owns much of the aircraft lifecycle. |
| Instruments | `web/aircraft/avionics.js` projects readings from the rendered six-pack or SR-71 text readout for the model. | These are readout adapters. Several instruments still update during browser paint. Display state, power, sensors and failure propagation need a simulation clock. |
| Graphics | One WebGPU renderer (`web/lab/hero/`). Each aircraft is a module under `web/lab/hero/aircraft/` with its own build, rig, materials and animation; `web/camera.js` holds its eye and contact heights. | `web/lab/hero/aircraft/index.js` and `renderer.js` still branch on the two aircraft for lamps, plumes and shading. A new aircraft needs both. |

The current browser catalog has two aircraft. The other aircraft and the G1000 are design cases. No placeholder entries are selectable.

## Contract to implement before expanding the fleet

1. **Version the configuration.** Resolve aircraft variant, airframe data revision, installation, avionics software, crew stations, scenario and navigation data at spawn. Record their IDs and content hashes in the log and snapshot. Preserve legacy defaults. Reject incompatible restores with the missing version named. Make the Rust registry authoritative for model IDs and control layouts. Generate the browser contract from it and validate every installation in CI.
2. **Give systems a clock.** Sample pilot actions at tick boundaries. Advance electrical, hydraulic, fuel, propulsion, actuator and control-law states in a documented order with explicit feedback delays. Integrate the rigid body using the resulting forces and moments. Sample sensors at their own cadences. Publish timestamped values with units, source and validity. Feed avionics only those signals and power states. Save filter memory, timers, queued events and mode state. Replaying without a display must produce the same indications.
3. **Separate actions from devices.** Give each action a stable ID, station, units, range, detents and semantics such as absolute axis, button down/up, encoder delta or guarded switch. Bind hardware, touch, clickable meshes, keyboard and model requests to that contract. Keep independent axes for independent engines. Sequence competing requests by tick and station with explicit ownership, physical override and a recorded transfer of control. Log both intent and applied controls for diagnosis.
4. **Share cockpit state.** Drive pixels, animations, sounds and accessible readings from a single station presentation. Offer a pixels-and-audio evaluation mode and a separate accessible mode with indicated values. Record the mode, assists and overlays. Keep evaluator truth in a separate process for blind trials. A browser page exposing developer tools cannot enforce that boundary.
5. **Bind geometry to measured datums.** Put eye points, seat travel, control pivots, display planes and click regions in one airframe coordinate system. Test sightlines across the eye box, moving parts at full travel, display occlusion, readable angular size and alignment of hit targets. Compare repeatable captures with dimensioned references. Record every estimated dimension and uncertainty.
6. **Load only the selected package.** Keep the catalog small, lazy-load code and assets, and validate required renderer capabilities at spawn. Move starts, trim, control laws, panel state, sounds, camera and restore hooks out of the page. The shared page should have no aircraft ID tests. A compiled Rust dispatch table is fine. Dynamic loading of untrusted native code is unnecessary.

## Proof sequence

| Exercise | What it must prove |
| --- | --- |
| Existing C172 and SR-71 | Reproduce current recordings, switches and failure behavior through the same host. Preserve distinct flight models. |
| Documented G1000 installation and an analog configuration | Switch suites without rewriting the integrator. Exercise cold boot, bus loss, stale data, sensor disagreement, display reversion, mode annunciation and restore mid-failure. |
| PC-12 and PC-24 variants | Handle different propulsion models, a single engine and independently controlled twins. Reuse devices only where the actual equipment and installation agree. |
| F-14 and F/A-18 variants | Exercise separate crew stations where applicable, configuration-dependent aerodynamics, control laws, actuator limits and degraded modes. |
| SR-71 regression | Keep high-altitude air data, inlet dynamics, fuel transfer, CG and control augmentation independent of general aviation assumptions. |

For each release, publish the supported variant and envelope, source provenance, test conditions, tolerances chosen before the run, measured residuals, uncertainty and known failures. Separate implementation checks from external validation. Keep holdout cases independent of tuning data. Run scripted maneuvers at multiple frame rates, native and Wasm replay, checkpoint continuation, failure injection and human/model input equivalence. A repeatable result can still be physically wrong.

This is an experimental educational simulator. Certification is outside the project scope.
