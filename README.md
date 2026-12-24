# gradsim

A physics simulator in the browser. The kernel is a deterministic rigid body. Airplane mode is one vehicle on it:
a Cessna 172P or an SR-71A out of Westchester County (HPN) or Beale (KBAB). Sky mode is an eye, a bearing and a
clock, over the same baked ground, including the 8 April 2024 total eclipse from Ohio. Orbit mode is the kernel
with a point-mass planet and nothing else, the same sandbox the kernel tests fly. The world is public data. The
sky is JPL DE440. The same inputs give the same bits in the browser and natively, and every flight can be replayed.
The page uses ES modules, WebGPU and WebGL2. Serving the source tree requires no build step.

The empty URL is the launcher. A scene is a URL: mode, place or lat/lon/height, time, camera, vehicle and start,
time rate. The contract, the examples (Ohio, and why a Cessna cannot fly that shadow), and the limits of the bake
are `docs/deeplinks.md`. `POST /mcp` on the Worker builds and reads those URLs. It stores nothing.

**Live: https://gradsim.com**

![Final approach to runway 16 at Westchester County](docs/hpn-chase.jpg)

**Flight graphics.** Calm desktop C172 flights at Westchester try WebGPU by default. If it cannot start, the page uses WebGL2. Phones, tablets, explicit low and medium tiers, checkrides, weather links, other regions and the SR-71 default to WebGL2. Add `&r=1` to force WebGL2 or `&r=2` to try WebGPU. In the console, `sim.renderer()` reports `hero` or `webgl`. The WebGPU quality buttons adjust internal resolution. Volumetric weather and checkride ghosts are still absent from the WebGPU flight view.

**Watch a training flight.** Run `./check.sh --practice` and then `python3 tools/watch_practice.py`. Open the printed local address to watch the C172 fly a Westchester circuit, a power-off 180 or the Jackson Hole ILS 19 final in synthetic weather. The player sends recorded pilot commands through the dual controls. Use **Panel**, **Power** or **Radios** to look closer while the recording runs. Click the same button again to return. Use **Take over** to fly from that instant. Training layers are opt-in. See the [flight checks and limitations](docs/cockpit-quality.md#practice-flights).

**C172 cockpit.** WebGPU and WebGL use the same C172P geometry, dial and radio artwork, and control animations, including on weather flights at Jackson Hole. Desktop world quality changes leave the cockpit in place. Mobile uses a lower tessellation of the same model.

**Cockpit checks.** Run `./check.sh --dials` before reviewing changes to the seat, panel, lighting or resolution. Inspect both [cockpit contact sheets and the acceptance checklist](docs/cockpit-quality.md). This check runs first in the GPU browser suite.

**Flight startup.** Run `.venv/bin/python tools/flight_startup.py --compare` with Chrome, WebGPU and Playwright. It loads the Westchester final in fresh browser contexts, flies a 200 ms model turn, then hands the throttle to the keyboard. The physics fingerprints must match with training layers off and with workers unavailable. The JSON output reports milliseconds. In the browser performance timeline, `sim:frame1` marks submission and `sim:hero-frame1-gpu` marks completion of the first WebGPU submission for the view. Neither measures display presentation. The `sim:prepare-*` jobs overlap, so their durations do not add up to load time.

Compare the [WebGPU cockpit](docs/hpn-cockpit.jpg), [panel scan](docs/hpn-panel.jpg) and [WebGL cockpit](docs/hpn-webgl.jpg) at 1440 × 900. To reproduce the two forward views, open `/?mode=flight&start=final&pilot=dual&t=2026-12-20T18:54:52Z` on the local server with `&r=2` for WebGPU or `&r=1` for WebGL. Add `&view=chase` for the exterior. The optional high-resolution world bake requires a server that maps `/lab/hero/world/data/` to the external data directory and `&worlddata=1` in the URL.

**Aircraft and pilots.** See [the platform review and migration plan](docs/aircraft-platform.md). The current installations are `?vehicle=c172&installation=analog` and `?vehicle=sr71&installation=tdi`. Add `&start=final&pilot=dual` for turn-based model control outside checkrides. A human can take over with the button or flight inputs. Use the button to hand back. Losing focus pauses and returns control to the human.

With Chrome and Playwright installed, run `.venv/bin/python tools/flight_deck.py --vehicle c172 --headless` for a local JSON-lines client. Substitute `sr71` for the jet. Add `--frames <new-directory>` for images. The first output is an observation. Send one line at a time.

```json
"controls"
{"hold":["pitch.pull"],"ms":200}
{"ms":500}
"read"
"handoff"
"quit"
```

In the browser use `flightDeck.controls()`, `flightDeck.read()`, `await flightDeck.step({ms: 200, hold: ["pitch.pull"]})` and `flightDeck.handoff()`. Use `tap` for switches. Turns last 1–5000 ms rounded to whole simulation ticks and pause between commands. The interface reports rounded indications and separate HUD captions including height above ground. It exposes a subset of cockpit controls. It does not attach a language model. The developer API remains available on the page, so use a separate client for restricted observations.

For a continuous yoke, trim rocker and power lever, send `await flightDeck.step({ms:100, axes:{pitch:0.04, roll:-0.02, trim:0.25, throttle:0.42}})`. Yoke positions and trim rate range from −1 to +1. Positive inputs pull, bank right and trim nose up respectively. The power lever uses 0 to 1. Release the rocker with zero to retain the wheel setting. Read the actual positions under `flightDeck.read().controls`. Each axis accepts one input source per command. The C172 practice pilot uses these controls at 10 Hz, relieving sustained yoke pressure with trim and hand-flying the flare. Auto-rudder remains active.

**C172 close views.** Use the view buttons in the menu or press F2 for instruments, F3 for power and trim, or F4 for radios. Repeat the same key, press Escape or choose Return to restore the previous view. The simulation keeps running. Drag the throttle or mixture up to push in, pull the flaps down through the detents, tap carb heat, or roll the trim wheel down for nose-up trim. Drag vertically or scroll on the altimeter setting, OBS and NAV 1 tuning knobs. NAV 1 steps through the simulator’s stations in VOR and ILS modes. Tap the left gyro knob to sync to the compass.

A model can tap `look.panel`, `look.power` or `look.radios` and read `flightDeck.read().focus`. Looking with these keys during a model turn leaves the model flying. Manipulating hardware takes over. A close view changes only the camera and pointer targets. For WebGPU performance investigation, add `gpuTrace=1` to a flight URL and inspect `sim.inspect("hero").gpuSample`. With timestamp queries available this reports the GPU span and each pass’s start and end time in milliseconds. Passes may overlap.

Run `.venv/bin/python tools/trace_practice.py` for all three live flights through rollout, or append `runway`, `power180` or `ils` to isolate one. It starts installed Chrome on Metal with the high tier and native 2560×1600 scene and canvas. KHPN uses WebGPU and KJAC uses WebGL 2 with HDR, 4× MSAA and volumetric weather. The training instruments are enabled explicitly. The trace checks new canvas submissions on every frame from control release through stop, including any pacing changes. It exits nonzero for a missed refresh, a gap over 17 ms, loss of quality or a failed landing check. JSON traces and stopped cockpit images go to `out/flights/native/`. WebGPU pass timings overlap. WebGL fence latency includes queueing and polling. These timings measure browser rendering. Display scanout is outside the trace.

Run `.venv/bin/python tools/flight_report.py out/flights/native/{runway,power180,ils}.json` to build `out/flights/report.html`. Pick a flight and click either plot to line up a missed frame with the pilot’s inputs.

To test a moving C172 on final, run `.venv/bin/python gpu_trace.py --pace --min-fps 59 --output out/hero/flight.json`. This uses installed Chrome, checks native resolution and counts new pictures over ten seconds after loading. The default viewport is 1440×900. Change it with `--width` and `--height`. The WebGPU pacer samples GPU timestamps even when tracing is off.

For the native 2560×1600 WebGPU check, run `.venv/bin/python gpu_trace.py --width 2560 --height 1600 --pace --seconds 20 --min-fps 59 --max-p95-ms 17 --output out/hero/native.json`. This pins the high tier and checks the output canvas and internal targets on every refresh. The trace counts new frames submitted by the page. GPU passes can overlap, so use the first-to-last timestamp span for the whole frame. In an interactive flight, `?mode=flight&r=2&quality=high&start=final&fps=1` keeps the full scale up to the pixel cap.

**Practice flights.** For the C172, choose Downwind, Power-off 180° or ILS final in the flight menu. Press R to repeat. Downwind begins abeam the 1,000 ft target at 85 KIAS, clean and 1,000 ft above threshold elevation. The power-off exercise closes the throttle at handoff. Both starts use an illustrative left pattern 0.55 NM from centreline. Power remains available for a go-around or another lap.

- `?mode=flight&start=power180&show=energy,pattern` starts with two optional learning aids. The local client also accepts `--start power180 --show energy --show pattern`.
- `?mode=flight&place=kjac&start=ils&wx=marine-layer` starts on the simulated ILS 19 final segment 5.5 NM out. NAV 1 is tuned. Q toggles heading and pitch hold. There is no automatic beam capture, published RNAV procedure, missed approach sequencing or terrain clearance guidance. Weather here is a synthetic overcast and mist preset. See [data and limits](DATA.md#jackson-hole).
- **Energy height** expresses mechanical energy per unit weight in feet. It adds height above the runway target to true airspeed squared divided by twice standard gravity. The rate uses up to two seconds of simulation time. Some kinetic energy must remain at touchdown. Wind, turns, configuration and drag affect range, so this figure alone cannot tell you whether you will reach the runway.
- **Circuit and landings** plots the track with the runway pointing up. The latest touchdown shows distance short or long and lateral offset. A departure above 100 ft rearms counting. The model receives the five latest contacts without the map polyline.
- **Training layers** start off. Enable each independently in Layers, with `show=energy,pattern,approach,ils` or with repeated `--show` arguments. Only enabled layers appear under `flightDeck.read().training`. The field is absent with all four off. These cues have no effect on controls or physics.
- **Approach geometry** uses the selected landing threshold and the same crossing height and visual slope as the approach spawn. The virtual aim point is the intersection of that slope with threshold elevation. The display shows its offset past the threshold and the remaining distance along the runway axis. The angle to aim uses horizontal range including lateral displacement. It does not predict where a flare will end.
- `lateralFt` and `driftKt` are positive right. `closingKt` measures motion along the runway. `pathErrorFt` is positive above the reference line. `pathErrorRateFpm` combines vertical speed with along-track closure times the reference slope. A positive rate means the aircraft is moving upwards relative to the line. `pathRateFpm` is the vertical speed that would maintain the current offset. Path cues blank on the ground, past the aim point or while moving away.
- **ILS monitor** uses the simulator's navigation model as a separate receiver for the target runway. It leaves the installed radio alone. The feed gives normalized needle positions from −1 to +1, displayed as percent of full scale. Positive localizer means needle right. Positive glideslope means needle down. Invalid channels show FLAG and return null. This is simulated needle data, without RF waveform modeling.

**Controls.** Touch: drag anywhere to fly; the throttle is on the right edge, flaps and trim at the bottom. The finger's
stick is a hand on a yoke (`web/pilot.js stepHand`): the circle's edge is the throw the airspeed leaves (the keys'
own authority, all of it at rotation speed and less as dynamic pressure grows; in pitch 0.70 of it, chosen from a new pilot's flare), the stick follows the finger on a
0.06 s time constant and returns to the trimmed position when the finger lifts (in pitch over a second; in the flare, low and at idle, a pull let go is held until the wheels are down or power is added, so a thumb lifted there does not drop the nose); the auto-rudder is on, and no finger,
brake or trim rocker stays held when the page is hidden or loses the window. Keyboard:
arrows stick, W/S throttle, A/D rudder, B brake, `[` `]` trim, G/Y flaps, Space pause, C view, F runway or final,
Q autopilot, P replay, M menu. The Menu has everything else (aircraft, place, time of day, the sky, layers,
quality, benchmark), the full key list and the data credits. On the launcher, 1, 2 and 3 open Airplane, Sky and
Orbit. URL parameters: `?mode=flight`, `?vehicle=sr71`, `?place=kbab|bkl|nyc|conus`, `?mode=observe`, `?mode=orbit`,
`?tier=low|medium|high`. A query of only a tool flag still opens the airplane.

**Run it locally.** The page needs no build:

```
python3 -m http.server -d web 8000     # then open http://localhost:8000/
```

**Build and deploy.** The hosted site is `web/` as Cloudflare Workers static assets plus a small telemetry Worker:
`npm ci && node scripts/build.mjs` writes the deployable output (JS and WebAssembly content-hashed), and
`docs/deploy.md` covers the caching rules, the deploy steps and what telemetry is collected (and how it is not).
Any static host can serve `web/` as it is (`docs/serving.md`).

**Run the gate.** `./check.sh` runs formatting, lints, the Rust and Node tests, the WebAssembly build and the
cross-target replay fingerprints (minutes). `./check.sh --browser` adds the headless-Chromium flights, layout,
budget and observer checks (25 to 40 minutes). Needs Rust with `wasm32-unknown-unknown`, Node 22 or newer, and for
`--browser` Python 3 with Playwright, numpy and Pillow. The Tape extensions run too when `TAPE_DIR` (a checkout of
[ivarvong/tape](https://github.com/ivarvong/tape) at `5c36a87`) and `NODE25` (a Node 25 binary) are set.
`HANDOFF.md` is the current state: what is verified, what is wrong, what is next.

**Licence.** Code: MIT (`LICENSE`). Data: US-government public sources, credited in the page's About panel; see
`DATA.md` for provenance and terms. Not affiliated with Textron Aviation (Cessna), Lockheed Martin, Lycoming or NASA.

# Engineering notes

How each part works, why, and what was measured. Written slice by slice, so later sections refine earlier ones.


A deterministic rigid-body flight core in Rust, compiled to WebAssembly, with a browser host.
One command checks everything: `./check.sh` (add `--browser` for the headless-browser flights).
The world it flies in is baked from public data by `bake/bake.py`.
Start parked on runway 16 at Westchester County (HPN), or press F (the Final button) to start one mile out on final.

## Kernel and extensions

`kernel/` (`simkernel`, about 450 lines, one dependency) is the part that has to be trusted: portable maths,
frame-typed vectors, integer ticks, the `Env` world seam, a rigid body, and the one `step` function.
It knows nothing about aircraft, planets or pilots. `kernel/tests` flies an orbit and a Hohmann burn with
a toy planet and a toy spacecraft whose control is a thrust in newtons.

Everything else plugs into one of two traits:

- `Env`: what the world is. `core/src/earth.rs` and `terrain.rs` are one implementation.
- `Forces`: what pushes on the body, under controls of the vehicle's own type. `core/src/vehicle.rs` is one.

`core/` (`simcore`) is the standard library on top: the Earth, terrain tiles, the Cessna, crash rules,
snapshots, the flight log and the WebAssembly boundary. The split changed no behaviour: the reference
flight's fingerprint is the same before and after.

Since the SR-71 work the kernel also integrates *stores* (masses that change: fuel per tank, engine spool) with
the body, under a stated momentum convention; see "The SR-71A" below. The two C172 fingerprints did not change.

## Extensions in Tape (local experiment)

`tape/` holds two programs in [Tape](https://github.com/ivarvong/tape) and a small in-process host.
Set `TAPE_DIR` to a Tape checkout and `NODE25` to a Node 25 binary and `./check.sh` runs them.

- `recorder.tape`: a flight recorder service. Flights begin once, rows arrive in numbered chunks, and every
  write can be sent again safely. The log read back replays natively bit-for-bit.
- `autopilot.tape`: a pure two-axis autopilot with no capabilities, asked for stick positions 30 times a second.
  The simulator records what it flew, so the flight replays without the autopilot.
- `sr71.tape`: the SR-71A's SAS and autopilot, asked for surface commands 30 times a second (see "The SR-71A").

## Layers

Each layer depends only on the ones above it.

| Layer | Files | What it owns |
|---|---|---|
| Vocabulary | `num.rs`, `frames.rs`, `time.rs` | Portable maths, frame-typed vectors and rotations, integer ticks |
| World seam | `env.rs` | The `Env` trait: gravity, atmosphere, surface, geodesy, all taking time |
| Vehicle | `vehicle.rs` | Force components: blade-element surfaces, fuselage, propeller, gear |
| Step | `sim.rs` | `step`: one pure RK4 function from state to state |
| In and out | `world.rs`, `snapshot.rs` | Spawning; the snapshot schema and its wire table |
| A flight | `session.rs`, `log.rs` | One vehicle in one world; the self-describing flight log and replay |
| Boundary | `ffi.rs` | WebAssembly exports |
| Data | `earth.rs`, `terrain.rs`, `c172/` | WGS84 rotating Earth with J2; baked terrain tiles; the Cessna 172P ("The Cessna 172P") |
| Host | `web/sim-host.js`, `world.js`, `sky.js`, `aids.js`, `render.js`, `layers/`, `index.html` | Core loading, recording, replay; the baked world and its geodesy; live Sun and Moon; what a pilot sees of an airport; the WebGL scene as layers; input |
| Bake | `bake/bake.py`, `bake/verify.py`, `bake/vendor_ephem.sh` | Public source data in, immutable world files out |

## Scene layers

The scene is a stack of layers ordered by what a VFR pilot needs. Every layer keeps the same contract:

1. **One public source and one bake product**, recorded with its provenance in `world.json`.
2. **One render pass** (`web/layers/<id>.js`) behind one interface, `{ id, label, source, draw(frame) }`,
   that can be switched off without affecting the others. Passes allocate when created, not per frame.
3. **At least one test phrased as a pilot task**, headless where possible.

`render.js` keeps the registry: the page lists and toggles it (the Layers button, keys 1 to 9, and
`sim.layers()` / `sim.layer(id, on)` for checks).

| Layer | Source | Bake product | Pass | Pilot-task tests |
|---|---|---|---|---|
| Sky | JPL DE440 via `@ephem/core`; atmosphere after Hillaire (2020) | `de440-*.bin` | `layers/sky.js` | `smoke.mjs`: the Sun and Moon agree with the live ephem API. `test/gfx.test.mjs`: zenith bluer than the horizon, the Sun reddens as it sets, the Moon's phase from the geometry matches the ephemeris |
| Terrain | USGS 3DEP 1/3", NOAA GEOID18; for drawing near the airport, USGS 3DEP 1 m | `*.simtile.bin`; `finedem-*.webp` | `layers/terrain.js`, `layers/terrain-fine.js` | `tests/terrain.rs`: the tile reproduces FAA runway elevations; take off from 16 over real terrain. `test/cdlod.test.mjs`: the quadtree tiles its region, neighbours differ by one level, the scene map within 1 cm. `bake/verify.py`: the 1 m DEM at the 16 threshold within 0.5 m of NASR's elevation |
| Aerial imagery | USDA NAIP (NY 2019, CT 2023) via USGS The National Map | `imagery-*.json` + `imagery-*/` WebP tiles | the terrain pass's albedo (`layers/imagery.js` streams) | `test/real.test.mjs`: pyramid addressing, level blending, streaming order, page tables; the photo's grid is the scene's at the 16 threshold. `bake/verify.py`: the painted threshold in the photo within 1.0 m of NASR's (level 7). `browser_check.py`: the photo changes the ground, streams to level 7 on final, and its paint lies under ours 400 m out |
| Runways (the airport's pavement) | FAA AIS Airport Mapping outlines; FAA NASR runway ends, widths, surface and treatment | `airport-*.json`, `runwaytone-*.webp` | `layers/airport.js` (the ground is drawn by the terrain pass; this switch is its pavement) | `test/runways.test.mjs`: the runway a pilot lands on runs from the FAA's 16 threshold to 34's, on the ground. `test/airport.test.mjs`: the outline holds every runway end and not the infield; the drawn ground is the physics surface within 1.5 cm. `bake/verify.py`: the FAA's runway polygons against NASR's ends and widths |
| Markings | FAA NASR marking codes; AC 150/5340-1M; taxiway lines from the FAA outlines and the photo | `world.json` runway ends, `airport-*.json` | `layers/airport.js` | `test/aids.test.mjs`: on final to 16 the pilot sees the Figure A-1 markings; 29's displaced threshold. `test/airport.test.mjs`: paint coverage and edges where the AC puts them; four lines at each holding position. `bake/verify.py`: holding positions found in the photo at AC 150/5300-13B's 250 ft |
| Lights | FAA NASR lighting and VGSI codes; AC 150/5340-30J, AC 150/5345-28H; photometry AC 150/5345-46F, steps JO 7110.65 | `world.json` runway ends | `layers/lights.js` | `test/aids.test.mjs`: two red and two white on the glide path, all white high, all red low; light colours from the codes. `browser_check.py`: the page's PAPI shows two red, two white from the final-approach start. `test/light.test.mjs`: beams 1 in the main beam and 0.1 on the 10 % curve, night steps for clear weather, RAIL 1,600 to 2,400 ft out |
| Land cover | MRLC Annual NLCD Collection 1.2 (2025) | `landcover-*.simgrid.bin` | the terrain pass: the photo's season, the fallback's materials | `test/surroundings.test.mjs`: Kensico is open water, the runway developed land, the histogram is a suburban county's. `browser_check.py`: it changes the ground (trees off) |
| Water | USGS NHD waterbodies and areas | `water-*.simvec.bin` | `layers/water.js` | `test/surroundings.test.mjs`: over Kensico Reservoir a pilot is over water at its published level. `browser_check.py`: Rye Lake's pixel is water-coloured by day |
| Roads | Census TIGER/Line 2025 primary and secondary roads | `roads-*.simvec.bin` | `layers/roads.js` | `test/surroundings.test.mjs`: I-684, I-287, I-95 and the Merritt pass within 30 m of FHWA bridge records that carry them; every road piece lies on the drawn mesh |
| Night lights | TIGER/Line 2025 local streets (S1400) and roads, NLCD developed classes | `streets-*.simvec.bin` (placed at load) | `layers/night.js` | `test/surroundings.test.mjs`: on after civil twilight, denser over more built-up land, the same every run. `browser_check.py`: lights appear at night and not by day. `test/light.test.mjs`: about 3 lux along a lit residential street (IES RP-8), nothing above the horizontal from a full-cutoff head. `bake/verify.py`: street length, none at the runway |
| Stars | Yale Bright Star Catalogue, 5th ed. (NASA HEASARC) | `stars-*.simstar.bin` | `layers/sky.js` | `test/light.test.mjs`: Meeus's sidereal-time and precession examples; Polaris at the latitude, Sirius rising in the east-south-east. `bake/verify.py`: Sirius the brightest, Polaris nearest the pole |
| Clouds | none yet (procedural fair-weather cumulus; parameters for a METAR) | (noise built at load) | `layers/clouds.js` | `test/real.test.mjs`: phase functions integrate to 1, steps conserve energy, the noise is the same every run and tiles. `browser_check.py`: the layer draws and switches off, soft edges (no neighbouring sky pixels more than 40 levels apart in a thousand), the tiers' march targets |
| Trees and buildings | USGS 3DEP lidar (NY 2018 project, flown 2019; CT 2016); FEMA/ORNL USA Structures | `objects-*.simobj.bin`, `buildings-*.simbld.bin`, `canopy-*.simgrid.bin` | `layers/objects.js`, `layers/buildings.js`, `gfx/forest.js`, `gfx/canopy.js` | `test/real.test.mjs`: decoded exactly, denser on NLCD forest than downtown, none within 50 m of a runway, under 1 % of crowns over NHD water; the crown mesh is closed. `test/things.test.mjs`: tree forms, impostor directions, the forest's index, roof template, derived trees. `bake/verify.py`: median height and runway clearance; buildings' ridges, runway clearance; canopy against the window's 1 m analysis and NLCD. `browser_check.py`: drawn only from the products |

### The airport environment

`bake/bake.py` carries what NASR publishes about each runway and runway end that a pilot can see, keeping the
raw code next to its meaning from the NASR record layout shipped in the same zip (`APT DATA LAYOUT.pdf`,
hashed in `world.json` under `sources.nasr.code_tables`): marking type and condition, edge light intensity,
approach lights, REIL, centreline and touchdown-zone lights, the visual glide slope indicator, glide path angle,
threshold crossing height, displaced thresholds, the beacon's colour and schedule, and remarks verbatim.
A code the layout does not define keeps `"meaning": null`.

`web/aids.js` is the pure model of what the pilot sees (no WebGL): markings as polygons, lights with the colour
seen from each end, and the PAPI. Every figure in it cites its paragraph; values read off a drawing are marked
APPROXIMATE, values picked inside a published range CHOSEN, and display-only values CALIBRATED.
`node --test test/` runs its tests against the real baked HPN data.

| Standard | Used for |
|---|---|
| AC 150/5340-1M Chg 1, *Standards for Airport Markings* | Table 2-1 schemes, threshold stripes (2.5, Table 2-2), designators (2.3, Figure A-6, Painting Note 2), centreline (2.4), aiming point (2.6), touchdown zone (2.7, Tables 2-3 and 2-4), edge stripes (2.8), displaced threshold bar and arrows (2.9, Figure A-7) |
| AC 150/5340-30J, *Design and Installation Details for Airport Visual Aids* | Edge, threshold and end lights (2.3), centreline and touchdown-zone lights (3.3), MALSF layout (7.4.1, Figure A-78), REIL (7.4.2), PAPI siting and aiming (7.4.4, 7.5.4, Tables 7-2 and 7-3, Figure A-83) |
| AC 150/5345-28H, *PAPI Systems* | The 3-minute red-to-white transition (3.2.1) |

### The world around the airport

What a VFR pilot navigates by: the reservoirs and the Sound, the highways, and where the towns and woods are.
`bake/surroundings.py` bakes it for the terrain tile's extent (N40.95 to N41.20, W73.85 to W73.60, about
21 by 28 km, already reaching past the pattern and the usual practice area, so no margin is added: outside the
tile there is no terrain to drape on). Every product is content-addressed and listed in `world.json` with its
bounds, sources, vintage and licence; `bake/verify.py` checks each against facts known independently of it.
`python3 -I bake.py --out ../web/world --surroundings-only` rebakes them without touching the tile.

| Product | Source, vintage, licence | Contents | Size (binary / as base64 JSON) |
|---|---|---|---|
| `water-*.simvec.bin` | USGS National Hydrography Dataset, high resolution, from The National Map's `nhd` MapServer (layers *Waterbody* and *Area*, large scale; service data refreshed October 2026, each feature's FDATE kept, e.g. Kensico 2015-12-10, Long Island Sound 2021-02-17). Public domain | 84 lakes, reservoirs, river areas, harbours and the Sound of 2 ha or more, clipped to the tile, simplified to 4 m, 6934 points quantised to 0.3 to 0.4 m; each with its NHD type, name and level | 46.8 KB / 62 KB |
| `roads-*.simvec.bin` | US Census Bureau TIGER/Line 2025, Primary and Secondary Roads, New York and Connecticut. Public domain | 351 lines classed by MTFCC: S1100 primary roads (I-684, I-287, I-95, I-87, the Hutchinson River, Merritt, Saw Mill, Sprain Brook and Taconic parkways; 422 km), S1200 secondary roads (645 km); simplified to 3 m | 56.5 KB / 75 KB |
| `landcover-*.simgrid.bin` | MRLC Annual NLCD Collection 1.2 Land Cover, product year 2025 (released 30 June 2026), 30 m, through MRLC's GeoServer WCS. Public domain | One NLCD class per terrain node (901 by 901), nearest 30 m cell, zlib-compressed | 136 KB / 182 KB |

In all, 239 KB of binary, about 320 KB as published, and 8 KB more of `world.json`.

### Imagery and measured objects (slice 7)

Two more products replace what slice 6 invented. Each is content-addressed, listed in `world.json` with sources,
dates, terms and bounds, and checked by `bake/verify.py` against facts independent of it.

| Product | Source, vintage, terms | Contents | Size |
|---|---|---|---|
| `imagery-<sha12>.json` + `imagery-<sha12>/<k>-<x>-<y>.webp` | USDA NAIP orthoimagery (natural colour, bands 1-3), from USGS The National Map's `USGSNAIPImagery` ImageServer (`exportImage`, resampled by the server into the tile's latitude-longitude grid). New York NAIP 2019 (0.6 m, flown 9 and 11 August 2019), Connecticut NAIP 2023 (0.3 m, flown 5-6 July and 1 September 2023). Public domain (USDA FPAC-BC). **Summer, leaf-on**: the sim's date (November) is not the photo's | 1,391 tiles of 256 x 256 (240 cover the tile, an 8-pixel gutter of the neighbours' ground): levels 0-4 over the whole tile (116 m to 7.2 m north-south a pixel), level 5 within 8 km of the airport (3.6 m), 6 within 3 km and along the runway 16 final to 5 km (1.8 m), 7 within 1 km of a runway or along the final to 3.5 km (0.90 x 0.68 m). WebP quality 80, method 6 (libwebp 1.6.0, deterministic for fixed settings) | 20.9 MB of tiles (levels 0-2: 0.34 MB; 3-4: 6.0 MB; 5: 7.4 MB; 6: 3.9 MB; 7: 3.3 MB) + 48 KB index |
| `objects-<sha12>.simobj.bin` | USGS 3DEP Lidar Point Cloud, Entwine Point Tiles on AWS Open Data (`usgs-lidar-public`): `NY_FEMAR2_Central_B1_2018` (project NY_FEMAR2_Central_2018_D19; GPS times put the flight 4 January to 25 April 2019, leaf-off) and `CT_Statewide_B1_2016` (project CT_Statewide_C16, 11 March to 5 April 2016), used where New York has no points. Public domain | Over N41.036-41.103, W73.752-73.663 (7.4 x 7.5 km around the airport): 263,861 trees (position, measured height, crown radius, evergreen flag, colour from the photo; 273,231 measured, 9,370 dropped by `bake/treemask.py`, see slice 8) and 4,352 buildings (footprint, height, eave, flat or gable roof, roof colour from the photo); 370 million points read (12 EPT levels in NY, 10 in CT: about 0.9 and 0.7 m point spacing) | 2.95 MB (3.9 MB as base64 JSON) |

Both are baked from cached inputs by `python3 -I bake/imagery.py web/world` and `python3 -I bake/lidar.py web/world`
(the cache, under `bake/inputs/`, is 2.3 GB of LAZ and 0.3 GB of TIFF; not in git). Downloads go through the session's
HTTPS proxy with its CA bundle (`SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE` are set in the environment);
TLS is verified. USDA's own NAIP service (gis.apfo.usda.gov) refused connections from here (reset during the TLS
handshake), so the USGS copy of the same imagery was used; New York's 2022-2025 state orthoimagery (orthos.its.ny.gov,
leaf-off, 0.3 m) was reachable but covers New York only (the airport is beside the Connecticut line) and its terms
were not confirmed, so it is not used.

**Imagery colour.** The tiles are the photograph's sRGB values with one correction: the Connecticut 2023 mosaic is
matched to New York 2019's (per channel, gain and offset in linear light, from each state's land within about 3 km
of the line, recorded in the index), so the two flights do not meet in a line. Everything else happens in the shader
(Rendering, below).

**Registration.** `bake/registration.py` reads the photo at the runway 16 end: the midpoint of the two runway edge
stripes (AC 150/5340-1M 2.8) across, and the start and end of the threshold stripes (20 ft and 170 ft past the
threshold, 2.5.2) along. Against FAA NASR's threshold, which the markings layer draws: **0.61 m across, 0.83 m along,
1.03 m in all** (13 cross-profiles; stripes found 5.0 to 51.25 m past NASR's threshold against 6.1 to 51.8 m drawn).
The scene-to-grid map that places the photo is good to 0.2 m (`gridFit`, test/real.test.mjs).

**Trees and buildings from the points** (`bake/lidar.py`, its header cites each step). On a 1 m grid: the highest
return (surface) and the ground returns' mean (bare earth, gaps filled, smoothed); their difference is the height
above ground. The classification has only ground and unclassified, so buildings are found by what the pulse did:
cells over 2.5 m where, over 3 x 3 cells, at least 75 % of the unclassified returns were single returns (a roof stops
a pulse; branches split it: Alharthy and Bethel 2002) and the surface is smooth, grouped into parts of 40 m2 or more
that fill at least 55 % of their minimum-area rectangle (parked aircraft do not). Footprints: that rectangle, or the
outline simplified to 1 m; heights the 90th percentile; a gable where the middle third along the long axis stands 1 m
above the long edges (51 of them). Trees: local maxima of the smoothed canopy height in a window that widens with
height (Popescu and Wynne 2004), each canopy cell given to its nearest top (a Voronoi stand-in for watershed
segmentation), crown radius from its area, height from the canopy at the top, evergreen where under 12 % of the crown's
leaf-off returns reached the ground. Median tree 22.0 m (95th percentile 31.5 m; 21.7 and 31.4 m before `bake/treemask.py` dropped what stood in water, on pavement and in footprints), median building 8.2 m, canopy over
3 m on 48 % of the area. Nothing within 60 m of runway pavement is kept. **Not collidable**: physics knows only the
bare-earth tile. Buildings under dense trees are often missed (their roofs return too few single returns): 4,352 is
fewer than the area has.

- **Water** (`layers/water.js`). Lakes and the Sound are what a pilot finds first from the air, and Kensico Reservoir and Rye Lake lie
  under the final approach to runway 16. Each body is a flat surface at its own level on the curved Earth (triangulated with holes, then
  cut to edges under 1 km so a chord never sags more than 2 cm below it). Levels come from the 3DEP tile, which is hydro-flattened: the
  90th percentile of the nodes two posts inside the shore. Kensico and Rye Lake come out at 108.1 and 108.0 m above sea level against a
  published 354 ft (107.9 m), the Sound at -0.04 m. Its shading is described under Rendering (Cox and Munk glint as a microfacet BRDF
  for a CHOSEN 2 m/s breeze, Fresnel reflection of the sky and clouds, filtered ripples). Under the water, the drawn lake bed is lowered 4 m
  (`drawnTile`): the hydro-flattened DEM is at the water's level and shore triangles would otherwise poke through in a staircase. Since
  slice 6 the bank nodes next to water are lowered too (0.5 m below the level, within one node of water in the fine mesh, one coarse cell
  outside it), because a bank node at the level raised whole shore triangles over the water; that strip is drawn as wet ground. Physics
  never sees this. Against the ground it lies on, the water moves towards the eye along each line of sight by more than the 24-bit depth
  buffer resolves there, so it never fights the terrain and stays where it is on screen.
- **Roads** (`layers/roads.js`). The highways are the lines a pilot follows and reports by. Ribbons 14 m wide for S1100 (one carriageway
  of a divided highway: three 3.7 m lanes and a shoulder) and 8.5 m for S1200, never thinner than 1.5 pixels (thinner roads are drawn
  fainter instead of thinner), fading out by class beyond 7 to 13 km (secondary) and 16 to 24 km (primary) so far roads do not shimmer.
  Each line is cut wherever it crosses an edge of the terrain mesh as drawn (rows, columns and the cells' diagonals, of the fine or the
  coarse mesh) and given that mesh's height there, so it lies exactly on the ground it is drawn over.
- **Land cover** (tints the terrain pass). Woods, towns and open land are how a pilot reads the ground between the lines. The terrain
  shader reads one filtered RGBA texel per fragment: the class's display colour and its impervious fraction. There is no extra pass;
  the layer switch tells the terrain pass whether to use them. Since slice 6 the texel holds materials, not colours (see Rendering).
- **Night** (`layers/night.js` and the terrain pass). After civil twilight (Sun below -6 degrees; a ramp from -5 to -7) roads and towns
  light up: points every 110 m along primary roads that are not parkways and every 140 m along secondary roads, and points scattered over
  developed land at 0.16 per node times the class's impervious fraction (NLCD: 10, 35, 65 and 90 per cent for classes 21 to 24); developed
  land also glows faintly in proportion to the same fraction. All of it is illustrative, labelled so in the code: no public inventory of
  luminaires exists. The Westchester and Connecticut parkways are left dark, as they are largely unlit.

Slice 5's draw cost of these layers, before the rendering foundation (slice 6 replaced the shading; its counts are under Rendering):

| Layer | Draw calls | Vertices | Triangles or points | Per-fragment work |
|---|---|---|---|---|
| Terrain (before) | 2 | 110,117 | 218,370 triangles | lighting, haze |
| Land cover | 0 (in the terrain pass) | 0 | 0 | one filtered texture read (901 by 901 RGBA, 3.2 MB) |
| Water | 1 | 7,732 | 7,883 triangles | Fresnel, two Cox-Munk lobes (`exp`, a few `pow`), three ripple cosines near the eye, haze |
| Roads | 1 | 65,044 | 64,342 triangles, blended | lighting, edge antialiasing, haze |
| Night lights | 1, at night only | 27,158 | 6,973 road and 20,185 town points, additive | a disc falloff (`exp`) |

Slice 5's timing (before slice 6, which has not been timed this way). Timing here is only possible on SwiftShader, Chromium's CPU renderer, which says little about a phone's GPU.
`SIM_FRAME_COST=5 python3 -I browser_check.py` measures the median interval between animation frames with the camera still,
alternating each layer on and off five times at 1280 by 800: about 220 ms a frame with everything on, by day and by night.
Each layer's cost (median, and range over the five) was within the noise or close to it: by day land cover +0 ms (-7 to +39),
water +17 ms (+9 to +25), roads +14 ms (-5 to +17), night lights (not drawn by day) -11 ms (-22 to -1); by night land cover
+11 ms (-46 to +17), water +0 ms (-58 to +45), roads +27 ms (+14 to +50), night lights -3 ms (-39 to +33). Summed, the medians
are about +20 ms by day and +35 ms by night, 10 to 15 per cent of a frame, with noise of the same size. No claim about 60 fps on an
iPhone or an M3 Mac follows from this, and none has been measured on one.

### The ground and the airport (slice 8)

What the pilot stares at for the last minute of every flight. Three products are new, one changed; each is
content-addressed, listed in `world.json` with source, date, terms and bounds, checked by `bake/verify.py` against
facts independent of it, and rebaked from cached inputs (`python3 -I bake/airport.py web/world`, then
`bake/imagery.py`, then `bake/terrain_fine.py`; inputs under `bake/inputs/`, not in git; `airport.py` needs `shapely`
at bake time only).

| Product | Source, date, terms | Contents | Size |
|---|---|---|---|
| `airport-<sha12>.json` | FAA Aeronautical Information Services, Airport Mapping feature services `AM_Runway`, `AM_Taxiway`, `AM_Apron`, `AM_Stopway`, `AM_Building`, `AM_Wind_Indicator`, `AM_Beacon` (ArcGIS Online, owner AeronauticalInformationServices_FAA; "Current Effective Date: 0901Z 07 Aug 2025 to 0901Z 02 Oct 2025" as the services state it). Terms, verbatim: "The data provided is for public use. See FAA DATA DISCLAIMER." (U.S. Government work) | 109 paved polygons with their designators (2 runways, 82 taxiway pieces, 23 aprons, 2 blast pads); the paved outline (NASR's runway rectangles and every AM polygon, unioned, gaps under 0.3 m closed, 5 cm simplification: 0.62 km2); **derived**: 62 taxiway centrelines (medial axis of the taxiways' union, Blum 1967, rasterised at 0.25 m, spurs pruned, smoothed, carried to the runway edge where fillets split them) and 21 runway holding positions (each where the yellow band of AC 150/5340-1M Figure A-18 peaks in the NAIP photo along the centreline, 30 to 110 m from the runway's centreline: all 21 found in the photo, median 76.5 m against AC 150/5300-13B Table 3-8's 76.2 m); 42 airport buildings, 4 wind cones, the beacon (carried, not drawn) | 84 KB (first frame) |
| `runwaytone-<sha12>.webp` | USDA NAIP NY 2019 (0.6 m) at level 8, resampled into each runway's own frame every 0.5 m | Each runway as photographed, its paint taken out: a morphological top-hat (Serra 1982) finds paint narrower than 12.5 m across or along, yellow lead-off lines by relative yellowness, aircraft as compact dark blobs; filled by Telea (2004) inpainting. What remains is measured: rubber, patches, paving lanes, weathering. Median linear luminance recorded per runway (the albedo scale) | 37 KB |
| `finedem-<sha12>.webp` | USGS 3DEP 1 meter DEM: NY_FEMAR2_Central_2018_D19 (published 2024-01-04) and, where New York has no data, CT_Statewide_C16 (2021-11-17), COGs read by range request; NAVD88 to ellipsoidal with the tile's own GEOID18 lattice. Public domain | The 1 m surface averaged onto the tile's grid at 1/12 of its node spacing (2.57 x 1.94 m) over 192 x 192 nodes (5.9 x 4.5 km, airport-centred), stored as its difference from the tile's bilinear height in 0.1 m steps (std 0.70 m, 1st-99th percentile -2.1 to +2.2 m, none clipped), lossy WebP q95 (encoding error 0.08 m rms, 0.74 m worst). At NASR's 16 threshold: 133.74 m NAVD88 against NASR's 133.81 m | 325 KB (after the first frame) |
| `imagery-<sha12>` (changed) | as slice 7, plus NAIP NY 2019 at level 8 | Level 8 (0.45 x 0.34 m, the photo's own 0.6 m) within 110 m of each runway centreline and 150 m past each end: 153 tiles. On the FAA taxiway, apron and stopway polygons (never the runways, whose paint the registration check measures) at levels 5 to 8, parked aircraft, vehicles and their shadows are taken out (pixels more than 24 grey levels from the pavement's 20 m median, connected, 4 m2 or more and not thin paint), and the yellow taxiway lines (the scene paints its own); Telea inpainting. Apron paint stays: it is real and the scene has no other source for it | +0.53 MB of tiles |

New York State's 2023 Westchester orthoimagery (orthos.its.ny.gov, leaf-off, 15-30 cm) was reachable, but its
`licenseInfo` is a warranty disclaimer ("The State of New York ... makes no representations or warranties ... The User
accepts the Data provided "as is" ...") with Westchester County GIS named as a source, not a public-domain dedication
or an open government licence: it is not used.

**The ground the wheels touch, on the physics surface.** The core's ground is the bilinear interpolation of the 1"
heights (`core/src/terrain.rs`), which no triangle mesh of the grid reproduces: two triangles per cell depart from it
by a quarter of the cell's twist (h00 - h10 - h01 + h11: median 0.2 m, up to 5.7 m around the airport). Every cell
within 45 m of pavement (2,505 cells; CHOSEN: past the edge of a 150-ft runway's graded safety area) is drawn by
`layers/airport.js` instead of the terrain mesh, cut into n x n sub-cells at the core's own bilinear heights with n
chosen per cell so that the departure |twist| / 4n^2 stays under 5 mm on cells with pavement and 1 cm on grass
(`web/airport.js groundMesh`; 51,805 vertices, 66,344 triangles). Measured (`test/airport.test.mjs`, 3 x 3 points in
every triangle against `tile.ground` at the same latitude and longitude): **worst gap 1.03 cm (on grass), under 5.4 mm
on any cell with pavement**. Physics is unchanged; the trade is that the drawn airport is the 1" surface's shape: real
1 m relief (crowned runways, ditches, swales) is not drawn where wheels can touch. **A later slice should move physics
to the finer surface** and draw that instead.

**Pavement** (`gfx/pavement.js`, every number cited or CHOSEN in the code). The edge: a signed distance field of the
outline (1 m texels, built at load; Green 2007), antialiased over its own screen derivative, so edges stay crisp from
the threshold to five miles. The shade, measured: on a runway its tone image (above), elsewhere the cleaned photo;
with the markings layer off, the runways show the photo itself (its paint included, for checking registration); all
scaled so that the runways' median is aged asphalt's albedo 0.12 (Oke 1987's 0.05-0.20), concrete where the photo is
1.45-2 times that. Detail, ILLUSTRATIVE: aggregate stones and grit (a code-generated 512 x 512 cellular texture over
0.4 m, two rotations), mottling at 0.2-1 m, stains at 38 m, crack sealant on some cell borders of a 7 m network,
longitudinal paving joints every 25 ft, transverse saw-cut grooves (FAA Item P-621: 1/4 x 1/4 in at 1-1/2 in, to
within 10 ft of the edges; NASR treatment GRVD), rubber streaks in each touchdown zone along the gear tracks and
single tyre marks near the eye, concrete slab joints at 20 ft on concrete aprons. A GGX lobe for the Sun and the sky's
Fresnel reflection (roughness 0.9 asphalt, 0.6 paint). `u_wet` (0 now) darkens and smooths it for weather later.
Every periodic or thin feature is evaluated as its exact coverage of the pixel's footprint along its own coordinate
(a box filter of a pulse train, Heckbert 1989), faded to its mean as the footprint nears a period (a box filter's
sidelobes beat into moire there); the runway at a grazing angle does not shimmer.

**Paint** (`web/airport.js`, `layers/airport.js`). Runway markings are `aids.js runwayMarkings` unchanged (AC
150/5340-1M), laid into one atlas in each runway's frame (0.5 m along by 0.25 m across): R the paint's signed distance
(sharp near the eye at any magnification), G its exact coverage (4 x 4 samples a texel, mipmapped, anisotropically
filtered, used once a pixel spans more than about 0.3 m), B the runway's tone. Paint is a thin film: the aggregate
shows through, edges are ragged by 1.5 cm, it greys with dirt and wears under rubber (albedo 0.55, weathered). At an
intersection the longer runway's paint wins (CHOSEN; the crossing runway's markings stop at its edge). Taxiway lines
(AC 150/5340-1M 4.2) are ribbons over the ground with their exact coverage across and their dashes along: centrelines
6 in wide on the derived centrelines; at each holding position four 12-in lines with 12-in spaces, the runway-side
pair dashed 3 ft on, 3 ft off (Figure A-18); enhanced centrelines for 150 ft before it (6-in dashed lines 6 in either
side, 9 ft on, 3 ft off: APPROXIMATE, read off Figure A-17); clipped by the outline. No taxiway edge lines or
signs: no public data says where they are (AC 150/5340-18 signs need positions).

**Fine terrain** (`gfx/cdlod.js`, `layers/terrain-fine.js`): a CDLOD quadtree (Strugar 2009) over the 1 m product's
region, 8 levels from 1.5-node leaves of 18 x 18 quads (one vertex per sample) to the whole region, one instanced
draw (two: nodes that overlap the wheel cells use a variant that discards them per cell); vertices morph towards the
coarser grid over the last 30 % of each level's range (150 m doubling on high, 90 m on medium; off on low), so there
are no cracks or pops between levels. Height: the tile's bilinear height plus the residual, whose weight is 0 on the
wheel cells' nodes, on water and lowered banks and within 4 nodes of the region's edge (rising over 3 nodes), so the
fine terrain meets the airport's ground and the 1" mesh outside exactly at their nodes (skirts cover what the coarse
levels leave). The residual is read at the vertex spacing's mip, normals by central differences at that spacing.
The 1" mesh's cells inside the region are drawn only until the product has arrived. Roads lie on it (their vertex
shader reads the same height, `FINE_HEIGHT_GLSL`). Terrain shadows are still the 1" horizon map.

**The photo's season** (`layers/terrain.js`, `gfx/season.js`): bare broadleaf woods keep each crown's own light and
shade against its neighbourhood at a mean albedo of 0.075 (slice 7 clipped it flat); grass goes dormant from mid
October to mid December (0.41 green on 26 November, was 0.6). Turf detail for grass at every distance, each octave
fading through its own mipmaps: clumps of about 25 cm, blades and stems at 3-15 cm, patches at 17, 61 and 233 m, some
greener and some straw (ILLUSTRATIVE). Just outside the pavement's edge the grass reads the photo 2.5 m further out,
so the photo's own pavement edge (a metre off, blurred) does not show as a grey fringe.

**Not done.** The photo's own shadows are not removed with the lidar surface model (NAIP records the date, not the
time; the slice-7 lift remains); New York and Connecticut still differ in texture (the colour match of slice 7
stands); no 3D grass; no taxiway edge lines, signs or apron markings beyond the photo's.

**Hooks for other layers.** Every ground surface (terrain, fine terrain, the airport's ground and paint, roads) is lit
by `surfaceLight` / `surfaceSpecular` in `gfx/surface.js`; object shadows go in `sunVisibility` there (one line, marked).
`terrain.heightAt(i, j)` gives the drawn height including the fine terrain (for placing objects); `FINE_HEIGHT_GLSL`
and `fineTerrain.bind` give it to a vertex shader.

**Cost** (`sim.inspect`, desktop, numbers16 and final300 views; the phone's medium tier in brackets).

| | low | medium | high |
|---|---|---|---|
| Airport ground: draw calls, vertices, triangles | 1; 51,805; 66,344 | same | same |
| Taxiway lines | 1 draw; 10,148 vertices | same | same |
| Fine terrain | not drawn (the 1" mesh is) | 1-2 instanced draws, 102-115 nodes x 433 vertices / 792 triangles: 44-50 K vertices, 81-91 K triangles | 192-250 nodes: 83-108 K vertices, 152-198 K triangles |
| Roads | 78,202 vertices (was 65,044: pieces of 4 m inside the fine region) | same | same |
| Texture reads, a pavement fragment | about 26: field 1, paint atlas 2, micro-texture 12, detail 2, photo 5 off the runways, lighting 4 | about 29 with the specular sky | same |
| Texture reads, a grass fragment | about 19 as slice 7 | about 28 (turf detail 7, near grain 2) | same |
| Fine terrain, a vertex | | 5 heights x (4 texelFetch + 2 reads) = 30 | same |

GPU memory added (exact, from the formats, all tiers): the airport's ground 1.04 MB vertices + 0.80 MB indices; the
pavement field 1620 x 2128 R8 = 3.45 MB; the paint atlas 4001 x 416 RGBA8 with mips = 8.88 MB; the micro-texture
512 x 512 RGBA8 with mips = 1.40 MB; taxiway lines 0.49 MB; fine terrain 2305 x 2305 R8 with mips = 7.08 MB, weights
0.07 MB, node grid and instances 0.03 MB; the imagery page tables grow from 60 KB to 240 KB (level 8). In all about
**23 MB**, the same on the phone (the largest, the paint atlas, could drop to 2 channels and a separate tone at 0.5 m
for 3.4 MB less). Physics memory and the 1" tile are unchanged.

**Downloads.** First frame: + the airport product, 84 KB. After it: the runway tone 37 KB, the fine terrain 325 KB, level-8
tiles 0.53 MB (streamed on demand near the runways). In all **0.98 MB added** (28.64 MB published against 27.69 MB),
111 published files (was 94: 10 level-8 packs, 3 new products, the packs table unchanged in count).

Screenshots (not in the gate): `python3 -I shots_ground.py <dir>` places the camera directly (`sim.pose`) at pilot eye
height on 16's numbers, 20 ft in the flare, taxiing towards a holding position, 300 ft on final to 16 and to 34, three
miles out, straight down over the ramp from 1,000 ft and over the state line from 2,000 ft, at noon, low Sun and dusk,
desktop and phone; `SEQ=1` flies eight frames from two miles to touchdown with half a second of streaming between.
### Objects everywhere, their shadows and the aircraft (slice 8)

Two more products, made by `python3 -I bake/wide.py web/world --ro-cache <another bake/inputs>` (its header cites each step):

| Product | Source, vintage, terms | Contents | Size |
|---|---|---|---|
| `buildings-<sha12>.simbld.bin` | FEMA / Oak Ridge National Laboratory USA Structures (FEMA's `USA_Structures_View` feature service, update of 13 September 2026; licence U.S. Government Works, per data.gov), with heights and roofs from the same 3DEP lidar | 113,028 footprints over the whole tile (112,265 USA Structures, 763 more found only by the lidar window's analysis), regularised into 137,172 oriented rectangles and 2,631 flat-roofed polygons. Roofs: 101,314 gable, 32,649 flat, 2,337 shed, 872 hip parts. Of the parts: 25,596 have height and roof form fitted to lidar points, 38,102 a measured height under a DERIVED form, 76,105 a DERIVED height (too few points, or a roof under trees); each part carries the flag. Roof colour from the NAIP tiles | 1.91 MB (2.55 MB as base64 JSON) |
| `canopy-<sha12>.simgrid.bin` | USGS 3DEP lidar (the two projects above), EPT depth 9 (NY) and 7 (CT) over the tile, one level more in the window: 84.0 million points, 773 MB of LAZ read | 1,850 x 1,399 cells of 15 m: canopy height (MEASURED: highest first return above the ground returns; its median ratio to the tallest crown the 1 m analysis found in the same cells is 1.01, correlation 0.87), crown cover (DERIVED: the share of first returns off the ground, calibrated per 0.05 to the measured crowns' cover in the window) and the leaf-off ground share (the window's evergreen test calibrated the same way); from `bake/treemask.py` a third plane, the quarters of each cell closed to trees (u16 per cell) | 3.54 MB (4.72 MB), of which the third plane 1.07 MB |

The USA Structures HEIGHT attribute is empty here, so every height is the lidar's or derived. The lidar points used outside
the window are about 3.8 m apart: a typical house gets 5 to 15 points, enough for its height but not its roof's form.

**Trees** (`gfx/trees.js`, `gfx/forest.js`, `layers/objects.js`). Eight forms generated at load by Weber and Penn's (1995)
recursion: red and white oak (two: forest-grown and spreading), maple, tulip poplar, beech and birch, eastern white pine,
eastern hemlock, spruce. 1,661 to 2,331 vertices each; trunk, limbs and branches as tapered tubes, twigs, leaves and needles
as cards whose textures (twig sprays with buds, a leaf cluster, flat conifer sprays, pine tufts) are painted in code. The
forms and their proportions are ILLUSTRATIVE; which form a tree gets is DERIVED: evergreen from the lidar's leaf-off test
(and NLCD evergreen forest where it is borderline), then the form nearest its measured crown proportions, mixed after the
FIA forest types for the county. Every tree is scaled to its measured height and crown radius. In the window: oak 64,313,
spreading oak 17,704, maple 86,854, tulip poplar 38,817, beech and birch 47,656, white pine 6,270, hemlock 6,978, spruce
4,639. Season: late November shows bare crowns (the twig cards) with oaks and beech keeping a share of brown, marcescent
leaves; summer shows leaf clusters; the photo's crown colour tints foliage. Beyond the window, trees are DERIVED per 1 km
cell from the canopy grid as the eye comes near (crowns of the window's own height-to-radius allometry filling the
calibrated cover, the tallest at the cell's measured height), and dropped far behind. Within the tier's mesh distance a tree
is its mesh; beyond, an octahedral impostor (Brucks 2018): each form rendered from 64 directions of the upper hemisphere
into an atlas at 4 x 4 supersampling, holding premultiplied albedo, coverage, an octahedral normal, depth and the foliage
fraction, re-rendered when the season moves; three frames blended per pixel, lit, shadowed and self-shadowed at runtime.
Mesh-to-impostor and impostor-to-shell hand-overs use complementary thresholds of the same screen-space noise (no double
density, no gap; checked frame to frame in `shots_things.py` SEQUENCE=1). Beyond the impostors the canopy is a surface
(`gfx/canopy.js`): a 75 m height field raised by the measured canopy height where the cover is over 25 %, lit by its own
slopes, coloured by the photo moved to the season. A light breeze sways near trees (illustrative).

**No tree in water, on pavement or in a building** (`python -I bake/treemask.py web/world`, after `bake/lidar.py` and
`bake/wide.py`; its header gives each rule). The lidar bake masks only the runways, and the canopy grid counts every
first return off the ground, roofs included, in 15 m cells that straddle shores and walls. So the products are tested
against the polygons the scene draws: NHD water, the FAA's runway, taxiway and apron polygons, the building footprints
(USA Structures as drawn, the FAA's airport buildings, the lidar's own roofs) and the roads at their drawn width. A
measured tree whose stem is within 1 m of one is dropped (9,370 of 273,231: 2,655 stood in water, 120 on airport
pavement, 4,109 in footprints, 699 on drawn roads). The canopy grid gets a third plane, a u16 per cell with one bit per
3.75 m quarter-of-a-side sub-cell that touches a polygon (or a local street, 3.5 m each side of TIGER's centreline):
`deriveTrees` places nothing there, so derived trees reach within 3.75 m of a shore, and the far canopy weights each cell by
its open share and ends where under half of the 75 m about a point is open canopy (at a straight shore, the shore). In
cells a footprint touches, the roof's share is taken out of the cover and the height is capped by the footprint-free
cells around (DERIVED). Derived trees over the whole tile: 2,782,330 before, of which 25,263 in water, 201,299 in
footprints, 18,780 on drawn roads and 97,491 on streets; 2,144,505 after, none in any. The counts are in `world.json`
(`treemask`), and `test/treemask.test.mjs` recomputes the zeros from the shipped files with the page's own placement.
`--veg <npz>` adds a vegetation raster (NDVI from NAIP's near-infrared band): derived trees only where most of the
sub-cell is vegetation, measured trees dropped where nothing under the crown is. Not yet baked with it.

**Buildings** (`layers/buildings.js`). Footprints regularised to right angles after Sampath and Shan (2007): the minimum-area
rectangle's orientation, then a cover by up to four largest rectangles of the outline rasterised at 0.5 m in that frame, or
a polygon simplified to 2.5 m when rectangles cover under 80 %. Roof forms by least squares on the lidar points in each part
(flat, shed, gable, hip; the simplest whose error is not much worse; Vosselman and Dijkman 2001); eave and ridge measured.
Drawn as one instanced 36-vertex template per part, shaped in the vertex shader, with 0.35 m eaves on houses. Facades are
ILLUSTRATIVE and painted in the fragment shader: storeys (2.9 m houses, 3.8 m others), windows with trim and a door on
houses, ribbon windows on other buildings, rolling doors and corrugated cladding on airport buildings (within 450 m of a
runway and over 500 m2), glass reflecting the sky by Fresnel, a seeded share of windows lit after dusk; filtered by their
screen footprint. Roof colour from the photo, except where the summer photo shows a crown over the roof (green), which
gets a shingle colour (DERIVED).

**Shadows** (`gfx/shadow.js`). Cascaded shadow maps of the Sun, or of the Moon when the Sun is below -4 degrees and the
Moon over 1 degree and 15 % lit, cast by trees (near meshes as they are; impostors as quads facing the light reading the
frame nearest the light's direction, so a bare crown casts a dappled partial shadow), buildings and the aircraft, received
by every surface: the shared `terrainShadow()` multiplies the terrain's horizon shadow by `objectShadow()`. Splits by the
practical scheme from the ground's nearest distance to the tier's shadow distance; one depth atlas.

**The aircraft** (`layers/aircraft.js`, `camera.js`). A Cessna 172P built in code from the TCDS 3A12 and POH dimensions
(span 10.92 m, length 8.2 m, wheel track 2.54 m, propeller 1.905 m; tested), with the core's gear and eye positions.
Views (key C, or the menu's View button; `sim.camera()` for checks): **cockpit** (the airframe around the pilot's eye:
cowl, glareshield and panel, windshield frame, doors, the high wing and its struts through the side windows; the glass is
not drawn from inside), **chase** (behind and above, following the heading) and **eye** (no airframe). The airframe in the
cockpit view is drawn with its own 5 cm near plane and its depth squeezed in front of the world. Over the glareshield the
view is 9.5 degrees down (the seat raised; the core's eye point sits about 0.25 m lower above the ground than a real 172
pilot's, so the model's propeller clears the ground by 9 cm instead of 28). Elevator, ailerons and rudder deflect with the
controls the core was given (schema names, TCDS travel); the propeller is a disc whose two blades are drawn analytically
and blurred over a 1/60 s shutter at the estimated RPM (sharp smears at idle, a faint disc at cruise). Its shadow
converges on its wheels in the flare. After dusk a landing light (100,000 cd, 14 degrees, CHOSEN) lights the ground
ahead through the same shared shading function. `browser_check.py` checks, on a phone held upright on final, that the
runway threshold stands above the sill.

**Per frame, counted** (`sim.inspect('objects' | 'shadows' | 'aircraft')`, on final 1,460 m out by day, cockpit view;
headless measurement on this machine, not a device):

| | low | medium (desktop / phone 393 x 852) | high |
|---|---|---|---|
| Trees as meshes (within) | none | 166 (90 m) | 511 (170 m) |
| Trees as impostors (within) | none | 32,881 / 25,691 (2.1 km) | 80,298 (3.5 km) |
| Tree vertices (mesh + 4 per impostor) | 0 | 449,956 / 421,196 | 1,291,168 |
| Buildings drawn (within, draw calls) | 886 (2.5 km, 14) | 3,552 / 2,035 (4.5 km, 30 / 21) | 8,900 (7 km, 55) |
| Objects' draw calls, scene / shadow pass | 14 / 5 | 48 / 48 (phone 37 / 48) | 83 / 94 |
| Shadow maps | 1 x 1024, to 400 m | 2 x 1536, to 1.2 km | 3 x 2048, to 2 km |
| Canopy shell | not drawn | 169,620 triangles beyond 1.7 km | the same beyond 2.8 km |
| Aircraft | 6,488 triangles, 2 draw calls | same | same |

Slice 7's medium tier drew 1.70 million crown vertices plus 0.30 million contact-shadow vertices and high 3.16 + 0.55
million; now medium draws 0.45 million tree vertices and high 1.29 million, with real branches near the eye.

**GPU memory added** (exact from the formats): impostor atlas (two RGBA8 textures with mips) 22.3 MB high, 12.6 MB medium;
the forms' meshes 0.85 MB; measured tree instances 9.50 MB (36 bytes each, replacing slice 7's 12.0 MB); derived tree
instances 36 bytes each, generated as needed (3.4 MB for 94,201 trees on medium, up to 11.6 MB for 321,896 on high, around the airport);
buildings 6.58 MB of instances and 7.95 MB of polygon mesh (replacing slice 7's 15.5 MB); canopy shell 4.52 MB; shadow
atlas 2.1 MB low, 9.4 MB medium, 25.2 MB high. On the phone's medium tier: about 56 MB against slice 7's 27.5 MB for trees
and buildings.

**Downloads.** 4.41 MB of binary added (5.89 MB as base64 JSON), all after the first frame (`world.later`).

**Known limits.** Device frame rates are unmeasured (SwiftShader only). The derived trees' positions are seeded, not
measured. Species are a plausible mix, not an inventory. Facades, colours of walls and lit windows are illustrative. The
cockpit's instruments are drawn into a 3D panel since slice 10 (Aircraft, cockpits and benchmark mode). The cockpit's sill covers the lower part
of the frame as in a 172; the eye view removes the airframe. Footprint regularisation is greedy; curved buildings stay
polygons. Low tier loads the tree and canopy data but draws no trees. Trees are alpha-blended (since the phone pass; see
"The phone"), unsorted within a cell: where two translucent crowns overlap the farther one drawn second can be hidden
behind the nearer one's haze.

## Rendering

The scene is rendered in physical units (illuminance in lux, luminance in cd/m2), each pass writing luminance
multiplied by the frame's exposure ("pre-exposed", Lagarde and de Rousiers 2014, so values stay in half-float range),
into a linear HDR target that is tone-mapped once. Code: `web/render.js` (frame, uniform block), `web/gfx/` (pure
models and the GPU passes), `web/layers/` (what is drawn). Every constant is either cited or marked CHOSEN in the code.

### The frame, in order

| # | Pass | Target, format, size | When |
|---|---|---|---|
| 0 | Transmittance table (40 steps per texel) | RGBA16F 256 x 64 | once at load |
| 0 | Multiple-scattering table (64 directions x 20 steps) | RGBA16F 32 x 32 | once at load |
| 1 | Sky-view table: 30 steps per texel, Sun and (when up) Moon | 192 x 108 (+2 wrap columns) of the shared RGBA16F 800 x 142 sky texture (`u_sky`) | every frame |
| 2 | Aerial-perspective table: 48 azimuths (+2 wrap columns) x 32 elevations x 16 distances to 90 km, 12 steps | 800 x 32 of the same texture | every frame |
| 3 | Terrain shadows: horizon test towards the Sun and the Moon, up to 32 height fetches each | layer 0 of the RGBA8 901 x 901 x 3 ground array (`u_ground`; layers 1 and 2: the terrain's normal, the land cover) | when either has moved 0.1 degrees (about every 24 s for the Sun) |
| 3a | Imagery tiles arriving: decode (createImageBitmap), upload to a scratch 256 x 256 sRGB texture, mipmaps, 4 copies into a cache layer; page tables rewritten | SRGB8_ALPHA8 array, R16UI mip chain (its finest level also carries the finest resident level per cell) | at most 4 (high), 3 (medium), 2 (low) tiles a frame, only while tiles arrive |
| 3b | Clouds: ray march (2 targets) then temporal resolve | RGBA16F + RG16F, then RGBA16F ping-pong; march at scene x 0.5 (high), x 0.25 (medium); history at scene x 0.5 on both (medium upsamples 2 x 2 over four frames) | every frame, medium and high |
| 4 | Scene: opaque layers (terrain with the photo, water, roads, runways, paint, buildings, tree shadows, trees), then the sky where nothing was drawn, then lights and the clouds' composite | RGBA16F + DEPTH24, 4x MSAA (low: none), scene scale x canvas | every frame |
| 4a | Depth resolve (blitFramebuffer), then screen-space occlusion for the next frame's surfaces: linear depth, ambient occlusion and contact shadows, filter and accumulation over frames (`gfx/occlusion.js`, `docs/render-buffers.md`) | DEPTH24 texture, scene size; R32F, RG8 and RGBA8 ping-pong at scene x 0.5 | every frame, high |
| 5 | MSAA resolve (blitFramebuffer) | RGBA16F, scene size | medium, high |
| 6 | Bloom: n downsamples (13 taps, the first Karis-weighted) and n - 1 tent upsamples added upwards | RGBA16F, 1/2 to 1/2^n | n = 4 medium, 6 high |
| 7 | Composite to the canvas: bloom (3 %), scotopic shift, chromatic adaptation, tone curve, sRGB, dither | canvas (RGBA8) | every frame |

**Samplers.** No program uses more than 12 (`gfx/gl.js SAMPLER_LIMIT`; a WebGL 2 fragment shader is sure of 16, and a
phone has exactly that). The ground's programs were at 15 and 16 until 6 December; three merges brought them to 12:
the terrain's shadow, normal and land cover as layers of one array, the sky-view and aerial tables in one texture, and
the photo's finest-level map in the page table's spare bits. The gate counts every linked program
(`budget_check.py`, "samplers"), and `test/samplers.test.mjs` holds the shared GLSL's own count. What a new pass may
add: `docs/render-buffers.md`, "Samplers".

Without float colour buffers (neither `EXT_color_buffer_float` nor `EXT_color_buffer_half_float`, or a format that
does not complete a framebuffer), the same passes write RGBA8: every scene pass applies the display transform itself
(`#define LDR`), the tables are packed x / (1 + x), and there is no bloom. The canvas itself is created without
antialiasing or depth; MSAA is on the scene target (`gl.getInternalformatParameter` gives the sample counts).
`?ldr=1` forces this path on a device that has float targets.

### Units and exposure

- **Sun**: 133.8 klx above the atmosphere (Darula, Kittler and Gueymard 2005), attenuated by the model's transmittance to
  the eye. **Sky**: its illuminance on a horizontal surface integrated on the CPU from the same model (`gfx/light.js`,
  tabulated every 0.25 degrees of altitude). **Moon**: Krisciunas and Schaefer (1991) eq. 8 for the illuminance at the
  phase angle (0.31 lux full), scaled by its distance; phase angle 180 degrees minus the Sun-Moon elongation (Meeus ch. 48),
  checked against the vendored ephemeris to 0.01 in illuminated fraction. **Sky glow**: 0.002 cd/m2 at the zenith, five
  times that at the horizon (CHOSEN, see `gfx/light.js`), when the street lights are on.
- **Twilight** is calibrated to measurement (slice 7): the model's isotropic multiple scattering kept 985 lux at
  sunset and 12.8 lux at the end of civil twilight; the AMS Glossary of Meteorology ("civil twilight") gives 585-410
  and 3.5-2 lux for a clear evening. The Sun's light into the sky (its tables and its illuminance together, so sky and
  ground agree) is scaled to 500 lux at 0 degrees, 3 at -6 and 0.008 at -12 (log-linear; `gfx/light.js TWILIGHT`),
  untouched above +5 degrees: now 500.5 lux at sunset and 2.97 lux at civil dusk (test/real.test.mjs).
- **Twilight colour**: the degree of chromatic adaptation falls with the light. It is 0.7 in daylight (CHOSEN) and
  never more; under about 100 cd/m2 of adapting luminance (the Sun 4 degrees up) it is Hunt's luminance term
  (Hunt 1991; Fairchild 1991), LA^(1/3) / (2 + LA^(1/3)): 0.58 at sunset, 0.31 with the Sun 4 degrees down, 0.2 at civil
  dusk, a few hundredths at night (`gfx/light.js adaptationDegree`). Twilight is shown blue, as it looks, and a lamp
  keeps its own colour against it: aviation white is warm white at every hour and red is red (test/light.test.mjs).
  Before 6 December 2026 the degree rose in twilight (to CIECAM02's 0.82) to hide a mauve sky, and its gains at -4
  degrees (0.75, 1.12, 0.58) turned every white light yellow-green and a lamp-lit cabin olive.
- **Ozone**: the Chappuis band's absorption per channel is its mean over the display primary's band (cross-sections
  of Serdyuchenko, Gorshelev et al. 2014 in 10 nm bins, weighted by the solar spectrum and the positive lobe of the
  primary's CIE 1931 colour-matching function): 2.107, 1.554 and 0.158 e-3 per km at the layer's peak, where
  Hillaire's single-wavelength values (680, 550, 440 nm) are 0.650, 1.881 and 0.085. The band peaks at 600 nm, and
  680 nm sees a quarter of it; with those the twilight zenith was purple (CIE x, y 0.286, 0.237 with the Sun 4 degrees
  down), and with the means it is blue (0.254, 0.245), which is what ozone does to twilight (Hulburt 1953). By day the
  Sun's light is 3 to 5 per cent less red: a white card in the open at noon moves from sRGB 217, 210, 204 to
  214, 211, 204 (`gfx/atmosphere.js OZONE`; test/light.test.mjs).
- **Aerosol phase** g = 0.7 (OPAC's continental aerosols; was 0.8). Against the CIE standard clear sky (ISO 15469,
  type 12), the sky's luminance relative to its zenith is now within 1.2-1.6 times 4 to 10 degrees from the Sun and
  within about 30 % from 20 degrees out, for the Sun at 26 degrees (noon) and 7 degrees (an hour before sunset); with
  0.8 the circumsolar sky was 2.3 to 2.9 times too bright, the "blown-out cream" towards the Sun.
- **Exposure** is incident metering (ISO 2720), from the illuminance at the eye computed from the Sun's and Moon's
  positions, not from the image: deterministic, no GPU read-back (which stalls a tiled mobile GPU), and the pilot's eye
  adapts to the light around it. Since slice 7 it is lowered towards what the view shows: the log-average luminance of
  35 directions over the frame (sky from the same atmosphere model on the CPU, cached; ground at the meter's assumed
  reflectance), the eye's adapting luminance in Reinhard et al. (2002). Only the excess beyond 1.2 stops (an ordinary
  sky's over the landscape) counts, at 70 %, at most 2 stops, never upwards (CHOSEN; `tone.js viewExposure`). Looking
  into a Sun 7 degrees up this lowers the exposure 1.16 stops; looking away, 0.44; at noon, under 0.3. A surface of the landscape's assumed mean reflectance (0.13,
  CHOSEN: +0.47 EV against an 18 % card for this dark late-autumn ground) is shown at the display key: 0.18 in photopic
  light, falling log-linearly through the mesopic range (CIE 191:2010: 5 to 0.005 cd/m2) to 0.03, and never more than
  4.5 display units per cd/m2 (the dark-adaptation limit, CHOSEN). It adapts exponentially in log space with the rod-cone
  time constants of Krawczyk, Myszkowski and Seidel (2005), 0.1 to 0.4 s, and at once after a jump of 4 stops.
- **Display**: the Khronos PBR Neutral tone curve (2024): identity to 0.76 and a soft shoulder, hue kept; scene mid-grey
  0.18 shows as 0.14 (sRGB 105/255); nothing below 8 (44 x mid-grey) reaches the last 8-bit code. sRGB encoding
  (IEC 61966-2-1); one 8-bit step of interleaved-gradient-noise dither (Jimenez 2014) against banding. Scotopic blue shift
  (Krawczyk et al. 2005) at half strength, and von Kries chromatic adaptation towards high-Sun daylight, of degree 0.7 by day
  (CHOSEN: incomplete, so a low Sun stays golden) and less as the light goes (Twilight colour, above).

### Techniques

| What | Technique | Source |
|---|---|---|
| Clear sky, aerial perspective | Rayleigh, Mie and ozone over a spherical Earth with look-up tables; multiple scattering by the isotropic Psi_ms approximation; aerial perspective as a table of in-scattering and transmittance, laid out by world direction and distance instead of [H20]'s camera froxels (no 3D texture, valid for reflections and clouds) | Hillaire 2020 [H20]; Bruneton 2017 (transmittance parameterisation, Cornette-Shanks phase) |
| Haze | Aerosol extinction from a meteorological visibility (60 km, CHOSEN for a clear November day; a METAR can set it), single-scattering albedo 0.9, scale height 1.2 km | Koschmieder 1924; Hess et al. 1998 (OPAC) |
| Sun | Disc of its true size, illuminance at the eye spread over it with linear limb darkening u = 0.6; bloom from the HDR chain | Neckel and Labs 1994 |
| Moon | Lit sphere from the Sun's direction, three times true size (legibility), surface luminance from its illuminance | Krisciunas and Schaefer 1991 |
| Stars | Since slice 8 the Yale Bright Star Catalogue to V = 6 turned by sidereal time (Light, below); the hashed field only until it has loaded | Schaefer 1990; Meeus 1998 |
| Terrain normals | One texel per node from central differences, mipmapped: shading no longer shows mesh facets | |
| Terrain shadows | Horizon test over the height field towards the light, with the Earth's curvature, penumbra of the Sun's radius widened to the 30 m sampling | Max 1988 (horizon mapping) |
| Land cover | Per-node material fractions (deciduous, evergreen, impervious, wet) read through noise-warped coordinates, so classes meet in irregular edges, not 30 m squares | Quilez (domain warping) |
| Materials | Visible albedos CHOSEN inside Oke (1987) Table 1.1; tree crowns (10 m cells, lit from the Sun's side), roofs and paving (25 m cells), field patches, stand-scale variation; all from one mipmapped, anisotropically filtered noise texture, so detail fades by its own filtering instead of shimmering | Perlin 1985; Worley 1996; Williams 1983 |
| Season | Deciduous leaf, autumn colour and grass greenness as smooth ramps between CHOSEN day-of-year dates for the lower Hudson Valley; 26 November: bare trees, grass going dormant | `gfx/season.js` |
| Water | Since slice 8 a rough mirror of what is there (Light, below): JONSWAP wave trains, height-field reflections from the previous frame, glitter paths of every light by the water; Sun and Moon glint as a microfacet BRDF (Cox-Munk slopes, U = 2 m/s CHOSEN, Smith-Beckmann masking), resolved slope variance taken out of the Cox-Munk variance (LEAN mapping's principle) | Cox and Munk 1954; Hasselmann et al. 1973; Walter et al. 2007; Olano and Baker 2010 |
| Roads | Aged asphalt; MUTCD lane lines (0.15 m, broken 3.05 m in 12.19 m, double yellow centre on two-lane roads); every stripe and edge by its exact coverage of the pixel's footprint (a box filter) | MUTCD 2009 3A.05, 3A.06 |
| Lights | Since slice 8 point sources drawn with the eye's point-spread function (CIE 135), fixtures' intensities and beams from AC 150/5345-46F at the JO 7110.65 step (Light, below) | CIE 135/1 (1999); FAA AC 150/5345-46F; JO 7110.65 |
| Ground albedo | The NAIP photo through a virtual texture: a texture array of resident 256-pixel tiles (4 mips each, the gutter keeps them seam-free), a page table as an R16UI mip chain (one texelFetch per level), the finest resident level per cell minimised over its neighbours and bilinearly filtered so the usable level changes smoothly where finer coverage ends; the fragment's level from its footprint (anisotropy up to 8 resolved), two levels blended. Linear values scaled so the tile's mean luminance is 0.10 (CHOSEN, Oke's ranges); its own shadows lifted 35 % towards half the local mean where darker (the photo was flown near midday in August); 30 m terrain normals at 80 %; season: vegetation (NLCD canopy, greenness, brightness for lawns) moved to the date's colour at the photo's brightness, bare broadleaf woods twice as bright as in leaf (litter and branches); grain where the photo is magnified (a texel over more than two pixels) and, under 0.6 m a pixel, class-aware lawn and asphalt grain | Barrett 2008; van Waveren 2009 (virtual texturing); Williams 1983 |
| Clouds (medium, high) | Ray march between the base and top spheres: coverage plan (3 octaves of 2D noise, bilinear, read through a warp from the shape noise growing to 350 m at the tops so sides lean and bulge) x cumulus height profile carving a 48^3 tileable Perlin-Worley texture (3.1 km) with Worley erosion; per sample a 3 to 5 step cone towards the light; dual-lobe Henyey-Greenstein (0.8 / -0.3, 70 % forward), 3 multiple-scattering octaves (a = b = c = 0.5), half-strength powder on the first; sky and ground ambient; analytic step integration; aerial perspective at the transmittance-weighted depth; interleaved-gradient-noise step offsets; a second, finer erosion octave within 5 km; temporal reprojection through the clouds' depth with 3 x 3 neighbourhood clamping (high: 85 % history, Halton jitter; medium: temporal upsampling, see "The phone"); composited with a 5-tap Catmull-Rom filter, clamped against ringing, only on the sky when the eye is below the base | Schneider and Vos 2015; Schneider 2017; Hillaire 2016; Wrenninge et al. 2013; Jimenez 2014, 2016; Karis 2014 |
| Clouds (low) | One 2.5D sheet at mid-layer on the curved Earth, soft-edged from the same coverage plan, two-stream slab light (g = 0.85) and a forward lobe | Bohren 1987 |
| Trees (slice 8) | Eight procedural forms (trunk, limbs, branches as tubes; twig, leaf and needle cards) by Weber and Penn's recursion; meshes near the eye, octahedral impostors of the same meshes (8 x 8 hemi-octahedral frames, three blended, normal and depth per texel) beyond, cross-faded by complementary screen-space noise; canopy shell beyond the impostors. See "Objects everywhere" below | Weber and Penn 1995; Brucks 2018; Engelhardt and Dachsbacher 2008; Sousa 2007; Golus 2017; Popescu and Wynne 2004 (treetops) |
| Buildings (slice 8) | Oriented rectangles with fitted flat, shed, gable or hip roofs, one instanced 36-vertex template; flat-roofed polygons; facades painted in the shader (storeys, windows, doors, airport cladding), box-filtered; lit windows at night | Sampath and Shan 2007; Vosselman and Dijkman 2001; Alharthy and Bethel 2002 |
| Object shadows (slice 8) | Cascaded shadow maps of the Sun or Moon (1-3 cascades by tier), stable (fixed spheres, texel snapping), 4 rotated 2 x 2 PCF taps, received by every surface through the shared shading function | Zhang et al. 2006; Dimitrov 2007; Valient 2008; Reeves et al. 1987 |
| Roads (with the photo) | By day the ribbon's surface at 50 % and its paint within 400-900 m (the photo shows the road; TIGER is within metres, not exact); in full at night | |
| Anti-aliasing | MSAA on the HDR target (4x high, 2x medium), Catmull-Rom upscale to a denser canvas; roads, lane lines and edges by analytic coverage; noise detail by mipmaps; light splats never under 0.6 px sigma; tree alpha by coverage | |

### Light (slice 8): lights, night, water, sky and post

What a pilot sees on approach and in the pattern, especially at night. Code: `web/gfx/{glare,photometry,streetlights,stars,
skyglow,watermap,glitter}.js` (pure models, tested in `test/light.test.mjs`) and the passes in `web/layers/{lights,night,
water,sky,clouds}.js`, `web/gfx/{pipeline,tone,atmosphere,sky-luts}.js`. Data: `bake/night.py` (below). Screenshots:
`python3 -I shots_light.py <dir>` (19 views by place and time, desktop and phone; `ONLY=`, `VIEWPORTS=`, `WAIT=` ms for
temporal history), not in the gate.

| What | Technique | Source |
|---|---|---|
| A point light | Its illuminance at the eye, E = I T / d^2 (T the air's transmittance from the aerial table), exposed for the luminance the light's own patch of retina adapts to (the frame's adapted luminance plus E times the mean of the eye's point-spread function over a disc of 0.1 degrees, the wander of the eye during fixation, by the frame's own exposure rule: a dim light keeps the frame's exposure, a bright one's E k tends to a limit, so a light at night is a point with a soft halo and not a disc; `gfx/glare.js pointExposure`), and spread by the eye's point-spread function: the CIE general glare equation for a 40-year-old with brown eyes (both CHOSEN). The PSF's sub-pixel core term (37 % of the light) is a Gaussian of 0.42 CSS pixels (never under 0.6 scene pixels), so a light is the same size on a phone at 3x as on a desktop; its peak is held at 4 display units by scaling its colour (a red light stays red). The rest of the PSF is evaluated per fragment at the fragment's angle from the light. Past one pixel's value of 0.5 the halo keeps that value and is stretched in angle as (excess)^(1/6): its far field then grows as the square root of E, Stevens's exponent for a point source, so a bright light reads brighter by a steeper, larger glow, never a flat disc. Sprites end where the halo falls under 0.004 display units, at most 24 px | CIE 135/1 (Vos and van den Berg 1999); Stevens 1961; CSS Values 4 (reference pixel) |
| Airport fixtures | Intensity by colour at full brightness and the beam: main region and 10 % curve per fixture (L-862 HIRL 10,000 cd white, L-862E threshold, L-850A centreline 5,000 cd, L-850B touchdown zone, L-861/L-860 omnidirectional), as two ellipses with a decade's fall between them, toe-in towards the centreline; seen from the side of the runway the eye is on. Brightness steps: HIRL, centreline and touchdown zone step 1 of 5 (0.16 %), MIRL, MALS and REIL setting 1 of 3 (10 %), PAPI step 3 (4 %) at night in visibility over 5 miles; the top step by day (CHOSEN); log-interpolated through twilight. MALS bars 10,000 cd, flashers 20,000 cd, PAPI 20,000 / 4,000 cd: CHOSEN (no AC figure read). The MALSR's RAIL: five sequenced flashers 1,600 to 2,400 ft out, flashing towards the threshold twice a second | FAA AC 150/5345-46F Tables 3-1 to 3-3; UFC 3-535-01 Table 12-2 and 3-5.3.3; FAA JO 7110.65 TBL 3-4-1, -4, -7, -8, -10 |
| Street and building lights | On the real streets: TIGER/Line 2025 local streets and the primary and secondary roads, a luminaire every 70 m (streets) or 50 m (arterials), lit with a probability rising with the NLCD impervious share (streets through woods, the reservoir roads and the parkways stay dark); 60 % LED 3000 K, 15 % 4000 K, 25 % sodium (old drop-lens heads that show a little light above the horizontal). Cobra-head Type II distribution (peak at 70 degrees from nadir, full cutoff at 90), 1,500 cd peak at 9 m on streets (3 lux on average along the street, inside IES RP-8's 3-4), 5,000 cd at 12 m on arterials. Each is drawn twice: its lamp, where the eye is inside its distribution (from an aircraft above a full-cutoff head, not at all), and its pool on the ground, I cos^3 / h^2 at 9 % reflectance, out to 3.5 heights, left to the terrain's average glow once under 2 pixels. Porch, window and yard lights: the NLCD scatter of before, 12 cd each. All placement and photometry is illustrative (no public luminaire inventory) | IES RP-8-21; IES Lighting Handbook ch. 26; NYSERDA LED conversions (lamp mix) |
| Light on water | Every light within 2.5 km of water draws its glitter path: over the patch of water where the slope needed to reflect it to the eye is within the display's floor of the Cox-Munk distribution (found per light in the vertex shader), each fragment evaluates the microfacet BRDF with the light's own illuminance at that point and the luminaire's intensity towards it; cut at the shore by the water mask; a moving cell sparkle (illustrative, mean 1) where a pixel covers few waves | Cox and Munk 1954; Walter et al. 2007 |
| Reflections | The reflected ray is marched (14 steps growing by 1.55 from 4 m, to about 3 km) over a height field of the ground plus what stands on it (3DEP, NLCD canopy and buildings at the lidar's median heights); what it hits, or the sky in its direction, is read from the previous frame's image where that was on screen (the photo, the trees, the clouds, the lights as drawn), blurred along the direction the unresolved slopes spread it (the sharp image under 1.5 px of spread, the bloom chain's quarter-resolution blur above 6 px); off screen, a dark land estimate or the sky table and cloud plan | Sousa, Kasyan and Schulz 2011; McGuire and Mara 2014 |
| Waves | Eight trains from the fetch-limited JONSWAP spectrum for 2 m/s over 2 km (peak wavelength 1.4 m), +-40 degrees about the wind, deep-water dispersion; their slope variance held to 70 % of Cox-Munk's measured total; each fades as the footprint stops resolving it and its variance goes to the glint and the reflection's blur | Hasselmann et al. 1973; Cox and Munk 1954; Olano and Baker 2010 |
| Shallows | Within about 20-40 m of the shore (the mask's coarse mips) the water's body is lighter and greener: illustrative (no bathymetry) | |
| Stars | The Yale Bright Star Catalogue to V = 6 (5,080 stars), precessed to the date and turned by Greenwich mean sidereal time over the airport; each a point source of 10^(-0.4 (m + 14.18)) lux times the transmittance along its line of sight, in its black-body colour from B-V; which show through the sky glow, the twilight and the moonlit sky follows from contrast | Hoffleit and Warren 1991; Meeus 1998 ch. 12, 13, 21; Schaefer 1990; Ballesteros 2012; Wyman, Sloan and Shirley 2013 |
| Sky glow | The zenith's 0.002 cd/m2 (as before) with a horizon dome brighter towards the towns and New York City: built-up land in the tile (NLCD impervious area) and the city and Nassau County (2020 Census populations, at 4,500 residents per km2 of impervious surface, Westchester's ratio) weighted by distance^-2.5; a 35 % floor everywhere; mean 1 over azimuth, so its illuminance is unchanged | Walker 1977; Garstang 1986; US Census 2020 |
| Clouds at night | Moonlight through the same march; light from the lit towns below on their bases: the upward illuminance of the region's mean night luminance (0.012 cd/m2, CHOSEN) in the lamps' warm colour | |
| Cloud light | The Sun's (or Moon's) beam is taken through the air above each sample (the transmittance table from the sample's height), not at the eye: a cloud keeps its sunlight when the eye below is in sunset haze, and is lit after the Sun has set for the ground; steps grow with distance (sample k at len (k / n)^2) instead of 1 km steps on grazing paths; bases rounded (coverage 55 % at the base, full by a quarter of the layer; the plan's warp no longer zero there), which removed the vertical streaks under the bases; in and above the layer the composite is depth-tested at the clouds' own depth | Schneider and Vos 2015; Hillaire 2016 |
| Haze colour | Aerosol extinction goes as wavelength^-1.3 (Angstrom; OPAC continental 1.1-1.4) instead of grey: the haze round a low Sun is white-blue, not cream | Angstrom 1929; Hess et al. 1998 |
| Night tone | The PBR Neutral toe (which maps the night key 0.03 to 0.006: moonlit ground black) scaled by cone dominance, 1 - rod sensitivity at the night key's luminance: the full curve by day, 14 % of it dark-adapted | Khronos PBR Neutral; Krawczyk et al. 2005; Thompson, Shirley and Ferwerda 2002 |
| Local adaptation | Where the bloom chain's blur at 1/8 of the scene (the surround) is brighter than 0.45 display units, the image is scaled by (0.45 / L)^0.45: lit streets at night and the sky round the Sun compressed towards the frame's key as an eye's local adaptation would, lit ground by day untouched | Reinhard et al. 2002; Ledda, Santos and Chalmers 2004 |

**Data added** (`python3 -I bake/night.py web/world`; inputs cached under `bake/inputs/night/`, not in git):

| Product | Source, vintage, terms | Contents | Size (binary / as base64 JSON) |
|---|---|---|---|
| `streets-<sha12>.simvec.bin` | US Census Bureau TIGER/Line 2025 All Roads, county files for Westchester County (36119) and the Western Connecticut planning region (09190), MTFCC S1400. Public domain | 8,279 local streets clipped to the tile, simplified to 4 m: 2,922 km, 41,340 points; no names | 346 KB / 461 KB |
| `stars-<sha12>.simstar.bin` | Yale Bright Star Catalogue, 5th revised ed. (Hoffleit and Warren 1991), NASA HEASARC table `heasarc_bsc5p` (from CDS V/50). Public domain, distributed without restriction | 5,080 stars to V = 6.0: RA, Dec (J2000, 20" and 10"), V, B-V; 6 bytes each | 30 KB / 41 KB |

Both load after the first frame (`world.later`), are listed in `world.json` with their sources, packed by `bake/pack_text.py` and
checked by `bake/verify.py` (street length; no street at the runway; Sirius the brightest at its SIMBAD position; Polaris).

**Work and memory added, counted** (from `sim.inspect`, `shots_light.py` places; SwiftShader, so no times):

| | low | medium | high |
|---|---|---|---|
| New render targets | none | none | none (local adaptation reads the bloom chain; reflections read the MSAA resolve of the last frame) |
| GPU memory added | water mask 1024^2 R8 with mips 1.40 MB; reflector heights 901^2 R16F 1.62 MB; night lights 57,209 x 40 B = 2.29 MB and their reflections 51,456 x 36 B = 1.85 MB; airport lights and their reflections 0.06 MB; stars 5,080 x 28 B = 0.14 MB: **7.4 MB, every tier** | same | same |
| Draw calls added | stars 1; night lights 3 per part (pools, reflections, lamps; 2 parts once the streets load) instead of 1; airport lights' reflections 1 | same | same |
| Night sprite fragments (upper bound: every light in the frustum at its full square, no air) | as medium | owner's view on final at 357 ft, phone 786 x 1704: 6,006 sprites, 0.30 M fragments; pools 7,891, 1.03 M fragments | desktop 1280 x 800: 9,367 sprites, 0.28 M fragments; pools 11,643, 1.05 M fragments |
| Water fragment | Fresnel, 8 wave cosines, mask (1, mip), glint x 2, sky table; no previous frame (no resolve): sky and cloud plan | + height field up to 14 reads, previous frame 1 (sharp) or 4 (blurred) reads, 2 projections | same |
| Composite | unchanged | + 1 read (the surround) | same |
| Glitter vertex work | 51,963 instances x 4 vertices: the patch (2 x 8 halvings of a slope evaluation) only for lights whose mirror point is on water and bright enough; the rest leave after one mask read | same | same |

At load, on the main thread: the water raster and its distance transform (1024^2, about 0.1 s in V8 here), placing about
57,000 luminaires along the streets, and the star vertices; none of it repeats. **Frame rate on an iPhone or an M3 is
unverified**: the counts above are what to reason from. The largest new cost is the pools' fill on a low final over
lit roads (about one screen of additive fragments at 4x MSAA): if a phone struggles, raise their minimum size or drop them
on the medium tier.

**Known limits of the light.** Taxiway lights are not drawn (no taxiway geometry in this world yet; `gfx/photometry.js` has
L-861T and L-852 ready). Building windows are not lit (the buildings belong to the objects layer). Car lights, the
airport beacon and apron floodlights are not drawn. Reflections read the previous frame: what was off screen or hidden
is estimated (dark land, the sky table), a fast turn shows it for a frame, and the low tier (no MSAA resolve) reflects only
the sky. Glitter treats each runway light's beam below the horizontal as 30 % of its main beam (CHOSEN). The night key,
the dark-adaptation limit and the local adaptation are CHOSEN models of the eye, not measured; there is no slow (minutes)
dark adaptation. Clouds seen from inside or just above the layer still show coarse noise and streaky texture (the 48^3
noise is 65 m a voxel); below the base, where the pattern is flown, the streaks are gone. Stars ignore nutation, aberration,
refraction and proper motion (all under a scene pixel except refraction near the horizon); no planets.

### What is measured, what is derived and what is procedural

- **Measured** (a public dataset says it): terrain heights; the ground's appearance (NAIP photo, summer 2019 NY and
  2023 CT); every tree's position, height and crown width and every building's footprint and height (3DEP lidar);
  water outlines and levels; roads; land-cover classes; the airport and its aids; the Sun and the Moon; twilight
  illuminance (AMS Glossary, as a calibration).
- **Derived** (a documented model applied to measurements): the photo's albedo scale and shadow lift; the season's
  colours on the photo and on the crowns (from the date, `gfx/season.js`, and NLCD); evergreen or not (leaf-off
  penetration); gable or flat roofs; crown shapes (an ellipsoid or a cone of the measured size); wall colour.
- **Procedural** (detail, not fact): grain where the photo runs out of resolution; twig and whorl patterns; the
  clouds (where they are; coverage, base, tops and drift are parameters, `CLOUDS` in `render.js`); ripples; stars (only until the catalogue has loaded);
  night lights' placement and photometry (on real streets); the water's sparkle and shallows; and, only when the imagery is off or not yet in, the old procedural ground.

### Quality tiers

Chosen by `?quality=low|medium|high` or the menu (Graphics); otherwise low without float render targets, medium on a
phone or tablet, high elsewhere (`gfx/quality.js`; how a phone is recognised and the frame-rate governor: "The phone", below).

| Tier | MSAA | Bloom | Scene scale | Imagery cache (layers, LOD bias, uploads a frame) | Clouds | Measured trees drawn within | Buildings |
|---|---|---|---|---|---|---|---|
| high | 4x | 6 levels | 1 | 256, 1 texel a pixel, 4 | volumetric, 1/2 x 1/2 of the scene, 48 steps, 5 light steps | 3.5 km | all |
| medium | 2x | 4 levels | 1 of 2x (the governor may lower it on a phone) | 160, 1.5, 3 | volumetric, march 1/4 x 1/4 upsampled to 1/2 x 1/2 over 4 frames, 24 steps, 3 light steps | 2.1 km | all |
| low | none | none | 0.75 | 64, 2.5, 2 | 2.5D sheet | none | all |

A frame after a jump (start, reset, capture) marches twice the steps, having no history to average with.

The high tier also has screen-space ambient occlusion and contact shadows (`TIERS.high.ao`: half resolution, 3 slices
of 4 steps, 10 contact steps). They are read one frame late through `irradiance()`, so they darken the sky's light and
the casting light's beam and never the finished picture. The medium tier has none: it would pass the tier's memory
limit, and its cost on a phone is not measured (`docs/render-buffers.md`, "Cost").

**Per-frame work, counted** (`sim.inspect`; on final to 16 by day at 1280 x 800, high tier, measured in `browser_check.py`):

| | low | medium | high |
|---|---|---|---|
| Draw calls, scene | 13 + 1 buildings | 15 + 1 buildings + 2 a tree cell | same (65 for trees and buildings on final: 32 cells) |
| Vertices: terrain 110,117; water 7,732; roads 65,044; runways and paint 2,219; lights 511 + PAPI; night points 27,158 (night only) | 212,000 | same | same |
| Vertices: buildings | 329,925 (189,149 triangles) | same | same |
| Vertices: tree crowns (23 each) and contact shadows (4 each) | 0 | 1,703,886 + 296,328 (74,082 trees, 35 draw calls) | 3,164,708 + 550,384 (137,596 trees) |
| Clouds | sheet: 1,681 vertices, plan 3 reads a fragment | 320 x 200 = 64,000 pixels (desktop; 197 x 426 on an iPhone) x up to 32 steps x (1 + 3) samples, resolve, composite | 640 x 400 = 256,000 pixels x up to 48 steps x (1 + 5) density samples (2-3 reads each), then a 10-read resolve; composite 1 read a pixel |
| Terrain fragment reads (photo resident) | normal, cover, shadow, aerial 2, transmittance; photo 5 (finest level, 2 pages, 2 tiles), magnification grain 2, close grain 2: about 14 | + shadow lift 5: about 19 | same |

**GPU memory added by slice 7** (exact, from the formats): imagery cache 256 x 256 x 4 bytes x (1 + 1/4 + 1/16 + 1/64)
= 348,160 bytes a layer: **89.1 MB high, 33.4 MB medium, 22.3 MB low**, plus page tables 60 KB and a 348 KB scratch tile.
Measured trees: one instance buffer of 273,231 x 44 bytes = **12.0 MB** (all tiers that load it). Buildings: 329,925 vertices
x 40 bytes + 567,447 indices x 4 = **15.5 MB**. Cloud noise 48^3 RGBA8 with mips: 0.5 MB. Cloud targets: march RGBA16F + RG16F
and two RGBA16F histories, 28 bytes a pixel: 7.2 MB at 1280 x 800 high, 1.8 MB medium; on an iPhone at 393 x 852 pt (scene
786 x 1704) medium **197 x 426 = 2.35 MB**. The phone's medium tier therefore adds about 64 MB (33.4 + 12.0 + 15.5 + 2.4 + 0.5)
to slice 6's 64 MB MSAA target and 10.7 MB resolve. The MSAA target was not reduced (the tier's 4 samples are a checked
fact; going to 2 was not tried on a device). The trees' and buildings' vertex formats are plain floats and could be packed
to about half.

**Downloads.** Unchanged first-frame products: terrain 1.62 MB, ephemeris 114 KB, water, roads and land cover 239 KB,
`world.json` 20 KB, `sim.wasm` 105 KB. The imagery index (48 KB) and the first three levels (21 tiles, 0.34 MB) follow the
first frame; nothing waits for them (the procedural ground shows until a tile is resident, then the photo fades in per
tile). A view on final wants about 250 tiles at high tier (**5.2 MB** fetched in `browser_check.py`'s flight) and 92 at medium (1.4 MB); the whole
set is 20.9 MB, the lidar objects 2.95 MB (loaded after the first frame), so **23.9 MB added in all** (about 32 MB as
published: WebP tiles are served as files, the objects as base64 JSON).

**Static hosting.** `bake/pack_text.py` copies everything but `*.bin` and wraps the binaries in base64 JSON (the host
refused raw `.bin`). The `.webp` tiles and the `.json` index are copied as files: I assumed, without testing the
published host, that it serves `.webp` (it serves images); if it does not, the tiles would need the same wrapper.

Screenshots (not in the gate): `python3 -I shots.py <dir>` (four places, four times, desktop and phone; each frame waits
for its imagery) and `python3 -I shots_approach.py <dir>` (five frames 40 m apart on final with half a second of
streaming between them, for popping and tile seams).

### The phone (portrait composition, clouds, trees, frame rate)

What an iPhone held upright showed (the owner's screenshots, 27 November): the cockpit view filled the lower 46 % of the
screen with a blank panel, the clouds were blocky smears, bare crowns were grey speckle, and the phone ran the high
tier at 22 ms a frame (medium 17 ms, p99 59 ms).

**Views per layout** (`camera.js defaultView`, until the pilot picks one). Portrait: **eye** (no airframe), the world
to the bottom edge with the instruments over it. A portrait screen's vertical field is wide (88 degrees on a 440 x 835
page), and a 172's glareshield is 9.5 degrees under the boresight, so the airframe would cover the lower 46 %, exactly
where the phone's 2D instruments already are. Landscape and desktop: **cockpit** (49 to 60 degrees of vertical field;
the panel takes the lower 37-40 %, under the instrument row). Cockpit, chase and eye stay selectable; the portrait cockpit
view puts the six instruments on the airframe's panel (two rows) and the glareshield and panel have a crinkle finish,
a lip and some light (ILLUSTRATIVE). `cockpit_check.py` asserts the default per layout and that, in portrait by day, at
least 97 % of the pixel rows down to the buttons show the world (`sim.coverage()` is the airframe's share).

**Which tier.** `gfx/quality.js deviceClass`: a phone is a touch device ((pointer: coarse), (any-pointer: coarse),
`maxTouchPoints`, or a phone or tablet user agent) with a screen under 600 CSS pixels on its short side, or any
"iPhone" / "Android ... Mobile" user agent; it gets medium. Before, only (pointer: coarse) was read, and the owner's
iPhone (in an app's embedded web view) ran high: that query did not match there, or the tier was picked in the menu
(no `?quality=` and nothing stored can choose high otherwise; which of the two is not known from here).

**Governor** (`gfx/governor.js`, tested): on phones and tablets unless a tier was asked for. When the median frame
interval over the readout's 4 s is over 19.5 ms on at least 90 frames, after a 6 s warm-up and 4.5 s after the last
change, it steps down one rung: medium at full scene resolution, 85 %, 72 % (72 % and 52 % of the fragments), then
low. It never steps up (under vsync a frame with headroom still takes 16.7 ms, so headroom cannot be seen without trying,
and trying is what oscillates), so it settles in at most three steps. The readout shows the step.

**Frame pacer** (`gfx/pacer.js`, tested in `test/pacer.test.mjs`): everywhere, unless `?pace=0` or the page is driven
by automation (`navigator.webdriver`: the checks and captures draw every frame at scale 1; `?governor=1` or `?pace=1`
turns it on there). It has two jobs.

*One even rate.* A display shows a new picture only on its refresh, so a page that draws whenever it can, on frames
that cost between one and two refreshes, is shown for one refresh, then two, by turns. The pacer measures the display's
refresh from the animation frames (`createRefresh`: from the page's first frames, and again whenever the window moves
to another display), picks one interval that is a whole number of refreshes (120 Hz: 8.3, 16.7, 25 or 33.3 ms), draws
on exactly those refreshes and lets the others pass. The base rate is the refresh divided by the largest whole number
that leaves 50 Hz (120 Hz: 60; 60: 60; 144: 72). A rate above it is taken only at full scale and only when the GPU
finishes a frame well inside the shorter interval; a rate below it (40, 30) only when nothing else holds the base rate.

*The scale that holds it.* On a desktop on the high or medium tier, unless a tier was asked for (`?quality=`, the menu,
`sim.tier`: then the tier and scale are kept and only the rate is paced) or `?governor=0`, it scales the scene target
(the canvas, HUD and page keep their size; the composite's Catmull-Rom upscales, MSAA resolves at the scene's size)
through 100, 85, 75, 67 and 60 %. It goes by late frames and by the time from the start of a frame to the GPU having
finished it (`gfx/gputime.js`: a fence after one frame in three, polled from timers): one step down after four one-second
windows running in which that time is a refresh past the interval, or over 12 % of frames are late and the GPU is the reason
(when the GPU finishes inside the interval and frames are late anyway, nothing is given up: a smaller picture would not
bring them back); one step up after 6 s of clean frames if that time is under 92 % of the interval. A step up that
fails is undone within half a second and the wait doubles (to 2 minutes). When 60 % fails three times running, high
becomes medium (never low, never back). Every change of scale reallocates the renderer's targets, a frame of 33 to
108 ms, so the gates are set for few changes. A scene target over 4 million pixels starts at 75 %. Nothing is judged
until the world has loaded. On phones the governor above still chooses the tier and the pacer holds the rate, lowering
it only when the governor's ladder is spent.

*The flight between frames.* The flight is stepped until it has reached the frame's time and the picture is drawn
between the last two ticks (`flight-page.js` `poseAt`: eye position and view attitude only; the flight, the replay and
its fingerprints are untouched). A frame that spans a whole number of refreshes is advanced by exactly that, which at
120, 60, 40 and 30 Hz is a whole number of 120 Hz ticks: the same number every frame, drawn on the newest tick.

`sim.renderScale(1)` pins a scale by hand; `sim.pacing()` and the frame-time readout show the scale and the rate held;
`sim.pace(refreshes, scaleStep)` holds a configuration for measuring, and `sim.frameLog()` gives what each drawn frame
showed.

**Clouds on medium.** The march stays at a quarter of the scene in each axis (on a 440 x 835 phone 220 x 418 =
92 K rays) but now 24 steps instead of 32, with a finer second erosion octave within 5 km (texture inside the outline,
not resolution). The history is at half resolution (440 x 836): each frame the rays go through one of the 2 x 2 history
pixels under each march pixel and a quarter-pixel inside it, cycling, so in 16 frames they visit every one of the 4 x 4
scene pixels; that history pixel takes 20 % of the new sample, the others are reprojected through the clouds' depth and
clamped to the march's 3 x 3 range. Composite: Catmull-Rom (5 bilinear taps) clamped to the 2 x 2 range, discarding
clear sky after one tap; below the base without writing depth, so the GPU's early depth test skips the ground (it ran
the composite shader on every pixel before). Counted (440 x 835): primary samples a frame 92 K x 24 (was x 32; high on
the same phone 368 K x 48, 8 times as many); density reads per ray at most 24 x (1 + 3 light) = 96 (was 128); resolve
368 K pixels x 13 reads (was 92 K x 11); composite 10 reads on cloudy pixels (was 1).

**Trees** are alpha-blended instead of alpha-to-coverage (objects.js `drawTrees`): partial coverage came out as the GPU's
dither pattern, grey dots over houses and water; now a bare crown is a soft haze. They are drawn after the sky (and the
clouds, below the base), impostors before the near meshes, still writing depth. Same draws and fragments.

**Long frames.** Measured causes and fixes (headless Chromium on this machine, main thread only, a phone at 393 x 852
flown down the final in 120 m steps; device times unknown): the imagery page tables were rebuilt on every frame that
uploaded a tile, 3.8 ms in V8 here, now 0.9 ms (built level by level; identical output, checked on 30 random tile sets),
and were then uploaded whole, up to 14.3 ms of main thread (the texture was in use), now only the rows that changed (up
to 3.2 ms); a derived-tree cell (a few thousand trees) was generated whole in one frame, 2 to 39 ms here, now a
generator run for at most 2 ms a frame (`DERIVE_BUDGET_MS`; one step can overrun it, 5.3 ms the worst seen); tile uploads stop after 2 ms a frame (`UPLOAD_BUDGET_MS`)
after the first; the terrain's horizon shadows are redone in four bands of rows over four frames (a jump of more than
2 degrees at once). Not fixed: replanning which tiles to want, up to 2.4-7 ms on the frame after 30 m of movement. The
Tape autopilot's call costs 34 microseconds of main thread in Node; the "3000 us" on the phone
was the time until its answer's microtask ran, after the rest of the frame (Safari's clock is 1 ms coarse), so the HUD
now shows the call's own time, averaged over calls.

**GPU memory, the phone's medium tier** (exact from the formats; 393 x 852 / 440 x 835): the clouds' history at half
resolution +4.0 / +4.4 MB (2.35 / 2.57 MB before, 6.38 / 6.99 MB now); the HUD's own full-screen 2D canvas at 2x is gone
(it draws on the instruments' canvas, 3x, redrawing what it covers), -5.36 / -5.88 MB, and one fewer full-screen layer
for the browser to composite each frame. Net -1.3 / -1.5 MB. Everything else unchanged.

**Unverified on a device**: every frame time; whether Safari dithered alpha-to-coverage as SwiftShader does; where the
governor settles; the memory as the browser accounts it.

### The phone's picture (29 November)

What the owner's iPhone showed (1320 x 2868 screenshots, a 440 x 956 pt screen at 3x, about 440 x 840 pt of page in
the app's web view) and why, from captures at that size with the page's own iPhone path (`?quality` unset, an iPhone
user agent), each governor rung held (`sim.governStep(i)`), judged at 1:1:

| Fault | Cause | Change |
|---|---|---|
| Every silhouette stair-stepped, struts dotted | The governor's last rung was the low tier: scene 0.75 of a canvas capped at 2x, no MSAA, so 660 x 1253 pixels stretched 2x by the browser. The phone screenshots also show its other marks: no trees, the 2.5D cloud sheet | The canvas is at the screen's own density (3x); the scene at 2x with MSAA, upscaled in the composite by Catmull-Rom (Keys 1981; 5 taps, Jimenez 2016) clamped to the 2 x 2 range; the ladder never reaches the low tier on a device with float targets |
| Clouds: veils with hard-edged blue "holes" | The sheet's (and the far deck's) light from the far side was `skyE (1 - R)`, which does not vanish with the optical depth: every pixel with any coverage got the sky's luminance added, cut off where the coverage test discards | The far side's light by the slab's diffuse transmission, 1 - R - exp(-tau / mu); LDR output premultiplied |
| Panel "crinkle" in coarse squares | A per-cell `sin()` hash of 4 mm cells, faded only once a cell is under a pixel; `sin` of large arguments is imprecise on mobile GPUs | The mipmapped, anisotropic detail texture (1.6 mm and 5 cm scales) |
| Navy glareshield and panel | Cabin light made colourless, then the display's chromatic adaptation (tuned for a yellow low Sun) turned it blue | Cabin light in the frame's illuminant colour |
| Dials small and unreadable | The 3D panel's dials at the seat's true distance are 57 pt on that phone | Portrait cockpit view fits the 3D six-pack beside the throttle. Use landscape for more of the panel |
| Propeller ring and a sliver in the cockpit | The disc's painted tips; the overlay's PAPI drawn with no occlusion | No propeller from the seat over 900 rpm; the PAPI overlay is gone (the units are in the scene, behind whatever stands in front of them) |
| Mid-ground mush | The photo cache: 72 tiles usable on medium (96 less 24 for the continental base), the plan capped to it: at 1,222 ft the view wants 174 tiles to level 5 (3.6 m) and had 22 of the 65 level-5 tiles | 160 layers on medium (152 usable after the base's 8); the plan discounts ground outside the view's cone (that view now wants 115) |
| Houses as toy blocks | No darkening at their foot; no shadow on the ground beyond the cascades' reach | Wall-base occlusion; an analytic ground shadow per house beyond the cascades (one quad, a slab test towards the Sun) |
| Stray white dot in the sky | The Sun, at its true size, with only the bloom's 3 % as glare | The CIE 135 glare (gfx/glare.js's PSF) added in the composite, occlusion measured on the disc |
| Horizontal banding on the runway (device only) | Not reproduced here. Suspects: `fract(sin(x) * 43758)` hashes (dither fades, seeds) whose `sin` degenerates on mobile GPUs; undeclared `sampler2D` precision (lowp by default in GLSL ES 3.00) | Every program now declares highp for floats, ints and every sampler type (gfx/gl.js PRECISION); one integer hash replaces every sin hash (gfx/gl.js HASH) |

**Resolution and anti-aliasing, counted** (a 440 x 835 pt page at 3x; page accounting, MiB):

| | before (medium, rung 1) | before (the owner's: low rung) | now (medium, rung 1) |
|---|---|---|---|
| Canvas | 880 x 1670, stretched by the browser | 880 x 1670 | 1320 x 2505 (+7.3 MB the browser holds, outside the page's accounting) |
| Scene | 880 x 1670 RGBA16F, 4x MSAA | 660 x 1253 RGBA16F, none | 880 x 1670 RGBA16F, 2x MSAA |
| Scene memory (colour, depth, resolve) | 44.9 + 22.4 + 11.2 | 6.3 + 3.2 | 22.4 + 11.2 + 11.2 |
| Photo cache | 88 layers, 29.2 | 56 layers | 152 layers, 50.5 |
| GPU memory, all | 247.8 | | 235.2 |
| Composite reads per canvas pixel | 3 | 1 | 3 + 9 (upscale) + 5 (glare, only with the Sun on screen) |

The trade: 3x without MSAA would shade 3.3 M pixels (2.25 times the 2x scene's 1.47 M) and leave every geometric edge to a
post filter; 2x with 4x MSAA costs 67 MB of samples. At 1:1 on the owner's view 2x MSAA and 4x differ only on the struts;
the 33.6 MB saved pays for the photo the views need (shots/crop-msaa4-i96-vs-msaa2-i160.png). On a desktop nothing
changes (high tier: 4x MSAA, canvas = scene).

**Governor** (`gfx/governor.js ladder`, medium): 1 the tier; 2 clouds 16 steps and 2 light steps, bloom 3 levels; 3 also
one shadow cascade to 700 m, tree meshes to 60 m and impostors to 1.4 km, houses to 3 km, trees at 45 % of their distance;
4 the scene at 85 %; 5 at 72 %. MSAA and the upscale stay on every rung; the low tier is reached only without float targets.

**Device report** (Menu, Graphics, "Device report"; or `?report=1`): a panel drawn into the page's own canvas, so a
screenshot carries it: device and browser (an app's web view says so), GPU string, density, canvas and scene sizes,
the scene's format, MSAA asked and obtained (`RENDERBUFFER_SAMPLES`), float colour buffers, float filtering,
anisotropy, largest texture and sample count, fragment and vertex shader precision (`getShaderPrecisionFormat`), tier,
governor rung and why (the median it stepped at), cloud targets, shadow cascades, bloom levels, photo tiles resident /
layers / wanted / finest level, frame interval median, p95 and p99, GPU memory and draw calls by the page's accounting;
and three patches rendered through the real pipeline: a 1-pixel checker and line fan (upscaling, filtering), a ramp with
its darkest tenth stretched (banding), and precision bars for highp, mediump and lowp (bars lit = mantissa bits).
Pure parts tested (test/report.test.mjs).

## The interface

One instrument, one design system (`web/pfd.js` UI, the same values as CSS custom properties in index.html): the
platform's UI sans with tabular figures, the UI monospace only in readout boxes; white current values, cyan selected,
magenta autopilot targets and trends, green normal ranges, amber caution, red warning; one translucent surface with a
blur, radius 10 (6 inside), 8-pt grid, 44-pt targets; canvas drawing at the device's pixel ratio with hairlines on device
pixels.

- **Outside views** (any orientation): the flight display over the world: speed tape (white flap arc, green and amber
  bands, red line, Vr, Vx, Vg, Vy bugs, 6-s trend), altitude tape (trend, the setting in cyan under it), vertical speed at
  the edge, heading strip (the autopilot's bug), bank scale with the slip bar; the middle of the view stays clear.
- **Cockpit view**: one panel: the dials on the airframe's panel in portrait; the 3D panel in landscape and on a desktop.
- **Engine strip**: RPM, fuel left and right, oil temperature and pressure as thin bars with their green ranges, values
  white, amber or red only out of range. Manifold pressure, fuel flow, EGT, volts, amps and failures are on the Systems sheet.
- **Annunciations**: one line under the heading strip, colour-coded, shown for 7 s when a condition begins, announced again
  if it returns (hud-status.js annunciator; strikes are events with a time). The mode line (autopilot, PAUSED, REPLAY) in
  pills under the menu button.
- **Controls**: Menu, AP, Systems and Pause at the top; brake and the flap lever's four detents under the left thumb; the
  trim rocker (with its scale) and the throttle lever (detents each quarter, the percentage on the knob) under the right.
  The Systems sheet: mixture, carburettor heat, magnetos, starter (held), fuel selector, as switches with states, and the
  readings. The briefing is a sheet with a Fly button; the data's credits are under Menu, About.
- The SR-71's switches take the flap selector's place in the thumb row; its own text readout is unchanged.

### Frame time

Menu, Graphics, "Frame time", or `?fps=1`: the median, 95th and 99th percentile of the interval between animation
frames over the last 4 s (from requestAnimationFrame timestamps, `gfx/frametime.js`), with the tier; a second line with
the scene target's size, its scale against the tier's and the governor's state; a third with the longest frame of the
last 4 s and the three largest parts of the main-thread work of the callback before it (physics `step`, the
`autopilot` call, each layer's `prepare` by id, `shadows`, `scene` submit, `post`, `panel`, `hud`) and the tiles
uploaded and tree cells finished in it. GPU time is not in the parts. **Frame rates on an
iPhone or an M3 Mac have not been measured**: this build machine only has SwiftShader, Chromium's CPU renderer. The counts
above are what to reason from; read the real numbers off the readout on each device and tier.

### Known limits

- **Device performance and phone memory are unverified.** This machine has only SwiftShader (about 1 s a frame at
  1280 x 800 now). The counts above are what to reason from; read the frame time off `?fps=1` on each device and tier.
  The medium tier's added 64 MB of GPU memory and 1-1.5 million crown vertices are the first things to cut if a phone
  struggles (smaller imagery cache, shorter tree distance, packed vertex formats).
- The photo is summer (leaf-on, August 2019 and July-September 2023): the season is modelled onto it (bare broadleaf
  woods, dormant lawns), not photographed; NAIP's own shadows point north-north-west from near midday. New York 2019 and
  Connecticut 2023 differ in texture across the state line even after the colour match.
- Outside 8 km of the airport the photo is 7.2 m a pixel (level 4): from low altitude it is soft there.
- Trees are measured one by one only in the 7.4 x 7.5 km lidar window; beyond it they are DERIVED from a 15 m canopy grid
  (positions seeded, heights and cover measured). Tree species and branch structure are illustrative forms, not the trees'
  measured shapes. Building facades are illustrative. Trees, buildings and the aircraft are not collidable. See "Objects
  everywhere", known limits.
- Clouds are not weather (no METAR yet); they do not shadow each other's sides beyond the light march; the composite
  has no depth test against objects when the eye is in or above the layer.
- Exposure follows the light and, since slice 7, part of the view; the view's sky luminance ignores clouds.
- Twilight is calibrated to three published points, not modelled better: its colour is still the three-wavelength
  model's (violet; chromatic adaptation hides most of it).
- The aerial table resolves 7.5 degrees of azimuth: haze near the Sun is slightly smoothed.
- The atmosphere's constants are compiled into the shaders: a new visibility needs a recompile.
- The LDR fallback blends lights in display space; it has not been seen on a device without float targets.

## Regions and observer mode (slice 9)

The world is a set of named **regions** (`web/world/regions.json`), each data plus a manifest, and the page has a second
mode, the **observer**: an eye at a place under the sky of an exact instant, with no aircraft and no physics. The
acceptance scene: the full Moon rising on 24 November 2026 from the 88th floor of One World Trade Center.

| Open | URL |
|---|---|
| The flight sim, Westchester, exactly as before | `index.html` (no parameters) |
| One WTC, 88th floor, moonrise 24 Nov 2026 (opens a minute before first limb, 10x) | `index.html?preset=wtc-moonrise-2026-11-24` |
| The same window, moonrise 23 Dec 2026 | `index.html?preset=wtc-moonrise-2026-12-23` |
| The same window, sunset over New Jersey 24 Nov 2026 | `index.html?preset=wtc-sunset-2026-11-24` |
| HPN runway 16 threshold, the same moonrise | `index.html?preset=hpn-16-moonrise-2026-11-24` |
| Any eye in a region | `index.html?place=nyc&lat=40.713&lon=-74.0132&h=320&ref=ellipsoid&bearing=54.9&el=-0.2&fov=20&t=2026-11-24T21:10:04Z&rate=10` (`ref` ellipsoid, msl or ground; without `t`, now in real time; `vis=` meteorological visibility in km; `quality=`, `fps=1`, `clouds=1` as in flight) |

### Regions

`regions.json` lists each region (id, name, bounds, the modes it supports, its manifest, time zone, its focus: the default
eye), the presets (place, eye, bearing, elevation, field of view, start instant, rate; each with a note of where its time
comes from) and the shared sky products (the Moon's map). A region's manifest is the same `world.json` format 3; it
lists what it has, and every layer draws what its manifest lists and nothing otherwise: New York has no fine terrain,
airport surfaces, trees or lidar objects; Westchester has no far field, skyline or city heights. Products shared by
both (the DE440 blocks and the star catalogue) are kept once, in `web/world/`, and referenced as `../`. With no place in
the URL, nothing changes for Westchester: `regions.json` is fetched 1.5 s after the first frame, for the menu's new "Look
(observer mode)" list. The flight stack is `web/flight-page.js`, loaded only for a flight, so an observer URL does not
download it and the observer module is not loaded for the default page.

| Region | Bounds | Modes | Products |
|---|---|---|---|
| `hpn` Westchester County Airport | N40.95-41.20, W73.85-73.60 | flight, observe | as before |
| `nyc` New York City from One World Trade Center | N40.60-40.95, W74.10-73.75 (tile), far field N39.95-41.75, W75.05-72.55 | observe | terrain (1.5"), water, roads, land cover, streets, imagery, far field, skyline (4 rings), city heights |

New York is **observation only**: its terrain tile is in the physics format (SIMTILE1, the core could load it) and the
manifest carries NASR's JFK, LGA and TEB, but no aircraft start is defined there and no flight was tried.

### Observer mode

`web/observer-page.js` (`index.html` loads it, and not the flight page, when the URL names a place, a preset or
`mode=observe`; the core is not loaded: physics, replay and both fingerprints are untouched), `web/observer.js`
(pure, `test/observer.test.mjs`).

- **Eye**: latitude, longitude, height above the ellipsoid, sea level or the ground. The scene is anchored on the ground
  under the eye, so its tangent plane is the eye's horizontal (camera-relative: positions stay small near the eye).
- **View**: bearing (true) and elevation; vertical field of view 100 to 1.5 degrees (the Moon's 0.55 degrees fills a third
  of the frame). Touch: drag to look (the drag moves the view by the angle it covers), pinch to zoom; desktop: drag, wheel,
  arrows, +/-. Near plane 20 m, far plane 170 km (24-bit depth: 0.4 m of depth resolution at 5 km, 58 m at 70 km, where
  only water and far terrain are).
- **Clock**: an instant, "Now" (real time) or time-lapse at -600, -60, -10, -1, 0, 1, 10, 60, 600x; a scrubber of three
  hours either side of the start, clipped to the baked ephemeris (16 Oct 2026 00:00 UTC through 5 Jan 2028 00:00 UTC).
  An instant outside that span is not representable: the clock, the scrubber and the flight Time button stop at the
  nearest endpoint, and a URL that asks for one says so. Space pauses, [ ] slower and faster.
- **Readout** (top): the local time in large type, then the zone, the date and UTC; Sun and Moon azimuth and apparent
  altitude, and the Moon's illuminated fraction; bearing, elevation, field of view and visibility. With `?fps=1` the
  frame-time line (tier, median, p95, p99, scene size, governor). Quality tiers, the governor and the menu (scenes,
  places, graphics, layers) as in flight.
  No 2D instruments.
- Clouds are off by default (`clouds=1` turns them on): they are procedural, not weather, and would hide the event.
- **Visibility** (`vis=`, km, or a preset's `visibility`): the haze the sky's tables are built for (Koschmieder; default
  60 km as in flight). The two moonrise presets set 150 km (CHOSEN: a clear evening after a cold front; the evening's real
  visibility is not in the data). It changes the tables (transmittance, sky view, aerial perspective) and the light; the
  few constants compiled into the scene shaders (the clouds' and water's own scattering) keep the default.

### The sky to almanac accuracy

| What | How | Source |
|---|---|---|
| Sun and Moon positions | The vendored `@ephem/core` (DE440) for the eye's own latitude, longitude and ellipsoidal height: topocentric (parallax), light time, aberration, nutation | `web/vendor/ephem-core.js`; checked against the live ephem API (`smoke.mjs`, and the values below) |
| Refraction | The core's own model, Bennett (1982) normalised to 34' at the horizon at 10 C, 1010 hPa, applied down to its floor (-1.6963 degrees: `sky.at(..., horizon)`), so a body below the level but above the dipped sea horizon is refracted. The same function in `web/observer.js` (tested to agree to 1e-7 degrees) | Bennett 1982; the ephem API's `conventions.refraction` |
| The squashed disc | Each limb refracted at its own altitude: the Sun and Moon are drawn as ellipses, the vertical semi-axis (upper - lower apparent limb) / 2 (6.0' of squash at apparent altitude 0) | `refractedDisc` |
| Extinction | Each pixel of the disc gets the atmosphere's transmittance along its own line of sight relative to the centre's (the beam's colour and illuminance are already the transmittance-weighted ones): the lower limb redder and dimmer | the sky model's transmittance table (Hillaire 2020; Bruneton 2017) |
| The Moon's face | Clementine UVVIS 750 nm albedo map (USGS Astrogeology, public domain), oriented by the IAU WGCCRE 2009 rotation model of the Moon (pole, prime meridian and the 13 periodic terms), so libration and the tilt of the axis as the observer sees it follow from the geometry; Lommel-Seeliger reflectance mu0 / (mu0 + mu) (no limb darkening at full Moon), normalised so the disc integrates to Krisciunas and Schaefer's illuminance (whose phase law holds the opposition surge); true angular size from the topocentric distance | Archinal et al. 2011 Table 2; Meeus 1998 ch. 53 (cross-check); Hapke 1981; Krisciunas and Schaefer 1991 |
| The dip of the horizon | The Earth's curvature is in the geometry (every vertex placed by its geodetic coordinates); terrestrial refraction (k = 0.13, the ephem API's) lifts every vertex by k d^2 / 2R in the vertex shaders (`bend`, regions.js), so the drawn sea horizon is at sqrt(2 h (1 - k) / R): 0.5624 degrees down from 352.8 m, 71.9 km away | Young 2006; test/observer.test.mjs |
| Stars | As before, turned for the eye's own latitude and longitude (the scene is anchored there), and now lifted by Bennett's refraction | Meeus 1998; Schaefer 1990 |
| Bright limb | The illuminated side follows from the Sun's direction on the sphere (the phase geometry); the ephemeris's bright-limb angle from the vertical is in `sim.sky()` for checking | `@ephem/core` |

Not modelled: seeing shimmer (not done), the Moon's colour (the map is one band, 750 nm, grey; the colour is the
model's sunlight tint and the air's), earthshine, refraction's effect on the disc's horizontal width (under 0.1').

**Errors against the ephemeris** (`test/observer.test.mjs`, `observer_check.py`):

| | Result |
|---|---|
| Moon's direction as the renderer gets it, every 30 s from true altitude -1.5 to +10 degrees (21:00-22:30Z) | azimuth and apparent altitude equal the ephemeris's to under 1e-9 degrees (the same function) |
| The drawn disc's centre, found in the picture (two captures, with and without the Moon) | New York 22:20Z (altitude 9.3): -0.0011 in azimuth, 0.0000 in altitude; New York 21:22:30Z (0.6 degrees, through the haze): -0.0008, +0.0002; Westchester 22:20Z: -0.0009, +0.0001 (degrees; tolerance 0.05) |
| First limb over an unobstructed sea horizon, same refraction model | 21:11:03.69Z against the ephem API's 21:11:03.70Z (0.01 s) |
| The second preset's first limb (23 December) | 20:53:24.73Z against the API's 20:53:24.74Z |
| The drawn sea horizon (sphere + bend) against the dip formula | under 0.0005 degrees |

**The Earth's shadow and the Belt of Venus** come out of the sky model unaided (Hillaire's single and multiple
scattering over a spherical Earth: rays towards the east pass through air the Sun no longer reaches). At 21:42Z (Sun
1.6 degrees below the horizon) the eastern sky in `shots_observer.py`'s frame 03 shows a grey-blue band from the horizon
to about 3 degrees and a pink band above it, fading into the blue by about 15 degrees, with the Moon 3.4 degrees up at
the band's lower edge; by 21:52Z (Sun -4.3) the shadow has risen and the pink has gone mauve. The pink is a little
salmon and uniform (the model's three wavelengths); no measurement of that evening's sky exists to compare with.

At 21:18:04Z the Moon's libration is -1.40 degrees in longitude and -5.54 in latitude (its south pole tipped towards
us) and its north pole is 33.1 degrees to the left of the observer's vertical: the "man in the Moon" is tilted that way
at moonrise in New York.

### The New York region

Every product is content-addressed, listed in `web/world/nyc/world.json` with source, vintage, terms and bounds, and
checked by `bake/verify.py` (now also over every region in `regions.json`). Rebake (inputs cached under
`bake/inputs/`, not in git):
`python3 -I bake/bake.py --out web/world/nyc --south 40.60 --west -74.10 --size 0.35 --step 1.5`, then
`bake/horizon.py web/world/nyc --south 39.95 --west -75.05 --north 41.75 --east -72.55`, `bake/imagery.py web/world/nyc`,
`bake/night.py web/world/nyc`, `bake/skyline.py web/world/nyc`; the Moon's map `bake/moon.py web/world`.

| Product | Source, vintage, terms | Contents | Size |
|---|---|---|---|
| terrain `N40.60W074.10-1.5s-*.simtile.bin` | USGS 3DEP 1/3", NOAA GEOID18. Public domain | 841 x 841 nodes at 1.5" (46 x 35 m) | 1.41 MB |
| water, roads, land cover | USGS NHD (October 2026 service), TIGER/Line 2025 (NY and NJ), NLCD 2025. Public domain | as Westchester's | 128 + 105 + 118 KB |
| streets | TIGER/Line 2025 All Roads, 12 counties (the five boroughs, Nassau, Westchester; Hudson, Bergen, Essex, Union, Passaic) | 11,515 km of local streets | 802 KB |
| imagery | USDA NAIP via USGS The National Map: NY 2019 (0.6 m, 9 and 30 August 2019), NJ 2023 (0.3 m, 9 August to 1 September 2023). Public domain. No colour match (the two states differ) | 561 tiles: levels 0-4 everywhere (10 m), 5 within 6 km of the focus (5 m), 6 within 2.5 km (2.5 m) | 10.1 MB |
| far field `horizon-*`, `horizoncover-*` | USGS 3DEP 1" (COG overview 1, 4"), 10 of 12 one-degree cells (two are open sea: no tile, set to 0 m); GEOID18; NLCD 2025 via WCS at 120 m. Public domain | 433 x 601 nodes at 15" (460 x 350 m) to about 100 km from the city in every direction; NLCD class per node | 521 + 71 KB |
| skyline `skyline-*-0..3.simsky.bin` | FEMA/ORNL USA Structures footprints (NGA's in New York City; licence U.S. Government Works); USGS 3DEP lidar NY_NewYorkCity (EPT on AWS; GPS times 2013-08-05 to 2014-04-21), depth 7 (1.5 m spacing, 82 M points) over the near box N40.695-40.770, W74.030-73.925 and depth 5 (5.8 m, 55 M points) over the rest. Public domain | 549,945 footprints: 337,343 with lidar heights, 87,344 with NGA's HEIGHT (New Jersey, no points), 125,197 DERIVED (9 m); 5,867 setback tiers, 104 masts/spires; 4,829 bridge parts (4,718 deck blocks, 111 towers); 4 rings from the focus (0-3, 3-8, 8-15, 15+ km) | 0.31 + 2.13 + 4.99 + 8.81 MB |
| city heights `cityheight-*` | the same lidar and parts | the highest of ground, lidar surface and every part on a 0.75" grid (1681 x 1681), for shadows | 2.33 MB |
| Moon `web/world/moon-*.webp` (shared) | USGS Astrogeology Clementine UVVIS 750 nm Global Mosaic 118 m v2.1 (asc-pds-services bucket, posted 2022-11-08). Public domain | 1024 x 512, block means of 90 x 90 pixels | 104 KB |

New York City's own open data (building footprints with roof heights, which include buildings since 2014) was not used:
its portal's terms page refused this machine (HTTP 403) and the dataset's metadata has no licence, so no open licence
could be quoted verbatim. NASA SVS's CGI Moon Kit refused downloads from here (HTTP 403); the USGS Clementine mosaic
was used instead. NAIP's own USDA service was not tried (USGS's copy of the same imagery, as for Westchester).

**Measured, derived, illustrative.** Measured: terrain, water outlines, streets, the photo, footprints, every lidar height
(roofs, setback tiers where the points show them, masts, bridge decks and towers), the far field. Derived: heights from
NGA's attribute (New Jersey) or 9 m (125,197 parts with neither); setback tiers' outlines (k-means on 2 m cells,
polygonised); bridge decks as 30 m blocks 3 m thick; city heights max-pooled on a 23 m grid. Illustrative: facades
(storeys of 3.5 m, bays of 1.6 m, glass, brick and stone by seed), roof colour, lit windows, the far field's town glow,
water body colour.

**What the data cannot show.** The lidar was flown in 2013-14 and the footprints are mostly NGA's of 2013: nothing built
since is here: not Hudson Yards, 432 Park Avenue, One Vanderbilt, Central Park Tower, the Long Island City towers of
2015-2025 (Skyline Tower, Court Square City View), the Brooklyn Tower, 56 Leonard's neighbours... One WTC is (topped out
2013). The Chrysler's needle is too thin for 2 m cells (drawn to the crown, 291 m of 319); the Empire State's tower above
the 86th-floor setback is lost into the setback tier (drawn at 320 m) but its mast is found (442 m against 443.2).
Bridge decks are found only over water (the dataset's class 17 is flight-line overlap, not bridge decks: approaches
over land are not drawn); towers where they stand 25 m above the nearest deck, outside every footprint; no cables.

**On the 54.9 degree bearing from the tower** (Vincenty along the WGS-84 ellipsoid; land and water from the region's
NLCD and the far field's, every 100 m): 0.5-1.5 km Tribeca and the Civic Center; 1.5-2.5 km Chinatown and the Lower East
Side; 2.5-4.1 km the East Village and Stuyvesant Town; **the East River 4.1-5.3 km** (off East 23rd Street); 5.3-8 km Hunters
Point and Long Island City (the line passes about 200 m north-west of One Court Square at 7 km); 8-12.7 km Sunnyside,
Woodside and Astoria / Jackson Heights; 12.7-14.1 km Bowery Bay, 14.1-14.7 km the west end of LaGuardia, 14.7-18.1 km
Flushing Bay and the East River off College Point; 18.1-18.8 km Ferry Point Park in the Bronx, just west of the
Bronx-Whitestone Bridge (its towers at bearing 57.7, 18.4 km); 19.1-21.4 km the Throgs Neck; from 21.4 km water: Little
Neck Bay and the Sound, past Sands Point (the tip of the Port Washington peninsula, Long Island, 29.1-29.4 km), then open
Long Island Sound **from 29.4 km to the Connecticut shore at Stratford, 86.7 km** — beyond the sea horizon (71.9 km). On
the Moon's rising azimuth, 53.8 degrees, the line crosses Hart Island (25.5 km) and reaches the Norwalk Islands at 65 km
and the Westport-Fairfield shore at 77-82 km: the highest land beyond 25 km on either bearing stands 0.001-0.004 degrees
above the sea horizon (13 m of shore 81.5 km out), i.e. not visibly. **The Moon rises out of the open sea horizon of Long
Island Sound**, not over a building or a shore: from 353 m everything in the city on that bearing is below the eye (a
building 1 km out would have to stand 340 m to reach the horizon).

### What the city costs

Representation: per 1 km cell, a mesh built on demand of every part whose height spans at least `pixels` scene pixels at
the cell's distance (high 1.0, medium 1.5, low 2.5): parts are stored tallest first, so a cell's mesh at a level is a
prefix; levels 0, 3, 6 ... 192 m. Two vertices per outline point (24 bytes: position, base height, seed, kind), walls
and a triangulated roof, normals from screen derivatives. Meshes are built within 6 ms a frame (more in `sim.settle`) and
kept under a memory budget per tier (high 96 MB, medium 32 MB, low 24 MB), least recently drawn out. The far field: one
polar mesh round the eye (1,080 azimuths by 180 rings, 1.5 to 170 km). City shadows: a march of 24 samples towards the
Sun over the city heights in the shared shading function (observer regions with a city only), starting 35 m out.

Counted with `sim.inspect` in headless Chromium (no times: SwiftShader), at the first-limb wide view (bearing 54, 4
degrees down; vertical field 80 degrees on the phone, 45 on the desktop) and a 2-degree telephoto on the Moon at 21:17Z:

| | low (desktop 1280 x 800) | medium (phone 393 x 852, scene 786 x 1704) | high (desktop 1280 x 800) |
|---|---|---|---|
| City, wide: draw calls, parts, vertices, triangles | 220; 13,290; 442 K; 637 K | 231; 22,494; 543 K; 770 K | 362; 62,528; 1.08 M; 1.50 M |
| City, telephoto | 54; 16,953; 241 K; 327 K | 40; 12,033; 194 K; 267 K | 54; 16,965; 241 K; 327 K |
| City meshes resident (cap) | 18-22 MB (24) | 22-28 MB (32) | 44-51 MB (96) |
| Far field | 1 draw, 194,400 vertices, 196,136 triangles (same on every tier) | same | same |
| Terrain (1.5" tile), water | 3 draws, 137,899 vertices, 243,130 triangles; water 1 draw, 36,758 vertices | same | same |
| City shadows | 24 texture reads a fragment for every lit surface (observer regions with a city only) | same | same |
| Facade fragment | about 10 reads (shadow march aside): aerial 2, shadow 1, sky 1 for glass, transmittance | same | same |

GPU memory, New York (exact from formats; the phone's medium tier): the scene's MSAA target and resolve as before (64.3 + 10.7 MB at 786 x 1704); imagery cache 33.4 MB (96 layers);
city meshes at most 32 MB (measured 22-28 MB); far field 8.6 MB (194,400 vertices x 32 bytes + indices); city heights
R16F 1681 x 1681 = 5.7 MB; terrain mesh and its textures about 15 MB (137,899 vertices x 44 bytes, indices, cover,
normals, shadows at 841 x 841); the Moon's map with mips 2.8 MB; water masks 2.8 MB; night lights 18.1 MB (247,104 points x 40 bytes on 11,515 km of real streets, 227,508 reflections x 36 bytes); bloom chain and sky tables about 5 MB. No trees,
lidar objects or fine terrain. In all about 199 MB on the phone's medium tier with the city at its cap (about 190 MB at the views measured),
against Westchester's medium tier near 200 MB, before the airport fields below.

**Airport pavement (30 November 2026).** The manifest's airports are JFK, LGA and TEB, as NASR runway rectangles (no airport-mapping product). Each airport is one signed-distance field at 1 m (`web/airport.js` `pavementField`). A field is at most `FIELD_MAX_TEXELS` (8192) on a side, or the device's `MAX_TEXTURE_SIZE` when that is smaller: the texel grows until the grid fits, so a field that cannot be a texture is not built. Measured from the runway ends: JFK 5,355 x 4,093 (20.9 MB), LGA 2,394 x 1,912 (4.4 MB), TEB 1,482 x 2,215 (3.1 MB), **28.4 MB** of R8. On the running page `sim.inspect("terrain").airportGround` reports the same three grids (5,356 x 4,092, 2,393 x 1,915, 1,479 x 2,216) and `gpuBytes` 45.0 MB, which adds the wheel meshes, the paint atlas and the 512² micro texture. One grid over all three runways is the empty ground between them: 26,778 x 26,277 texels (`test/airport.test.mjs` asserts that product is over 100 million). Encoding it allocated a Float32 of 2.8 GB and retained 671 MB of bytes, which the page then uploaded. Headless Chromium, the Tudor City URL (`lat=40.7490&lon=-73.9702&h=12&ref=ground&bearing=299&el=0.8&fov=10&t=2027-07-13T00:20:00Z&vis=150`), phone viewport 393 x 852 at 3x, iPhone Safari user agent, sampled about 2 s after `sim.observer` existed and before any skyline mesh was uploaded: JS heap (`performance.memory.usedJSHeapSize`) **913 MB before** the split and **159 MB after** on the medium tier, **231 MB** with `quality=low` (the fields do not depend on the tier). The skyline of that camera is 28 cells and 6.4 MB, under the 32 MB cap. `vis` changes the haze tables only; the far plane stays 170 km. Chrome's process RSS on this machine went from 2.3 GB to 1.6 GB. The iPhone was not run; 913 MB of heap plus a 671 MB texture is over a WebContent jetsam limit, and 159 MB plus 28 MB of fields is not. Desktop Chromium at 1280 x 800 rendered the same scene and once died with "Aw, Snap! Error code 9" during the old allocation. Buildings still stream: at `quality=low` this view wants 40 imagery tiles, 136 on medium, 232 on high, a few uploads a frame.

The same bound covers the other two grids this page sizes from geometry. The wheel-cell distance grid is at most `WHEEL_GRID_MAX` (1500²) floats: several polygons are solved one at a time, and one outline that still does not fit coarsens its 5 m texel. Runway paint grows its texel until the texture fits, and `runwayPaints` grows it again until the stacked atlas fits. JFK 13R/31L is 14,511 ft, which at 0.5 m is 8,855 texels, over 8192; the atlas of the two longest runways is capped. Westchester's longest runway stays at 0.5 m by 0.25 m (it fits). The baked grids are fixed by their files and sit under the WebGL2 minimum of 4096: terrain up to 1,180 on a side, land cover the same, city heights 1,681, the water mask 1,024. Imagery page tables, shadow maps and the micro texture are tier constants. `observer_check.py` loads this URL at 393 x 852 at 3x and checks the peak JS heap and `airportGround.gpuBytes` against `budgets.json` `observerPhone` (512 MiB and 64 MiB). On Playwright Chromium the peak was 405 MB, 229 MB still in use three seconds later, and `gpuBytes` 44.1 MB; the paint atlas of the two longest runways was 8,184 x 538.

**Downloads.** Before the first frame (binary): `world.json` 46 KB, `regions.json` 4 KB, terrain 1.41 MB, water, roads
and land cover 0.35 MB, ephemeris 0.11 MB: **1.93 MB**. The first usable moonrise frame adds the far field (0.59 MB),
the Moon's map (0.10 MB) and the near skyline ring (0.31 MB): **2.94 MB**; the rest streams after (skyline rings 1-3
15.9 MB, city heights 2.33 MB, streets 0.80 MB, imagery 10.1 MB as viewed): **31.4 MB in all** for New York. As
published (`bake/pack_text.py` wraps binaries in base64 JSON): first frame 2.56 MB, first usable moonrise frame 3.87 MB, New York in all 39.1 MB (its directory; the Moon map and shared files aside). The published site: 169 (was 130) files.

**Device frame rates are unverified**: this machine has only SwiftShader. The counts above are what to reason from.

### Checks

- `test/observer.test.mjs` (node, in the gate): refraction, dip, squash, the Moon through the rise, first limb (24
  November and 23 December), Meeus example 53.a and the IAU frame against it, the clock, the URL and presets.
- `test/skyline.test.mjs` (node, in the gate): the rings decode, tallest-first prefixes, meshes, the eye's tower hidden,
  landmarks against published coordinates and heights, the far field's Sound at sea level, the city heights.
- `test/airport.test.mjs` (node, in the gate): the HPN pavement, wheel mesh and paint as before, and New York's three
  airports as three fields at 1 m whose bytes stay under 32 MB. The union of those runways at 1 m is over 100 million
  texels; a field is not allowed to allocate it. A wheel grid over a 40 km outline stays under 1500² floats. JFK 13R/31L
  at 0.5 m is wider than 8192; the paint and the stacked atlas are not.
- `observer_check.py` (in `check.sh --browser`): the drawn Moon's centre against the ephemeris in each region, the menu,
  and back to the flight page. The Manhattanhenge URL at 393 x 852 at 3x stays under `budgets.json` `observerPhone`.
- `bake/verify.py`: every region's products as hashed; New York's water near sea level, the Sound in the far field, One
  WTC and the Empire State Building drawn within their published roof-to-tip heights.
- `shots_observer.py <dir>` (not in the gate): the headline frames, a 12-frame time-lapse 21:14-21:40Z, the other presets
  and the landmarks at telephoto, phone (393 x 852 at 3x) and desktop (1280 x 800).

**The headline frames** (`shots_observer.py`, phone 393 x 852 at 3x on the medium tier, desktop 1280 x 800 on high; looked
at, not measured; the moonrise preset's 150 km visibility): at first limb (21:11:04Z) the wide view shows the city below
the eye lit warm on its west faces with long shadows, the East River, Queens and the hazy Sound; at that scale the first
limb is not visible. **Half-risen** (21:13:20Z, a 1.6-degree field centred on the Moon): the upper half of the
disc stands on the sea horizon of Long Island Sound, pale orange through 70 km of air, the maria faint; under it, 15-25
km out, the shores of Flushing Bay, College Point and the Bronx (Ferry Point, Throgs Neck) as rows of low buildings seen
almost edge-on. Behind the half-risen Moon there is nothing but the Sound's sea horizon (71.9 km): the Connecticut shore
on that azimuth (53.8-54.2 degrees: the Norwalk Islands at 65 km, Westport-Fairfield at 77-82 km) stands at most 0.004
degrees above it. At 21:17Z (3 degrees) the disc is clear of the horizon; in the 12-frame time-lapse (21:14-21:40Z,
8-degree field, bearing 56) it climbs beside One Court Square while the Earth's shadow rises under the pink band and the
city loses the Sun. At 21:42Z the Belt of Venus frame; at 21:52Z dusk with lit windows (street lights follow from about
21:57Z, when the Sun passes -5 degrees). With `&vis=60` (the default haze) the Moon is invisible until about 21:19Z
and clear only by 21:23Z: through 60 km haze a Moon at the horizon is about 10^-4 of its brightness overhead against a
bright sky. The 23 December preset, the sunset over New Jersey (the Sun's flattened disc and its glitter on the Upper
Bay over Liberty and Ellis Islands) and the HPN runway 16 observer (the Moon is behind the airport's north-east woods at
21:25Z) render as their presets say.

At telephoto the buildings far away are the real footprints and heights, not a shell: the level of detail is chosen by
screen size, `levelFor(distance, radians per pixel, pixels)`, and the radians per pixel are the view's (field of view
over the scene's height), so at a 1.6-degree field every part of every cell in view is drawn (level 0, measured: 12,033
parts in 40 cells on the phone). What makes them look like flat slabs is the angle: from 353 m, buildings 15-25 km away
are seen 0.8-1.3 degrees below the horizontal, so their roofs are foreshortened 50-fold and rows of attached houses read
as long blocks; the land and water strips between them are the bays and shores on that line. The composite dithers by
one 8-bit step after tone mapping (as in flight) at every magnification. No z-fighting was seen in the 1.5-3 degree
frames (water against shore, buildings against the ground at 3-20 km); depth resolution is computed above, not measured.

**Landmarks** (`test/skyline.test.mjs`; from the eye at 40.7130 N, 74.0132 W, 320 m above the ellipsoid; apparent
elevations with curvature and k = 0.13):

| Landmark (published: source) | Distance | Bearing drawn / published | Top drawn / published (elevation, degrees) |
|---|---|---|---|
| Empire State Building (40.7484333 N, 73.9856556 W; roof 381.0 m, tip 443.2 m: Wikipedia, CTBUH) | 4.57 km | 30.670 / 30.589 (+0.081: the drawn footprint's centroid against the published point) | mast 442 m / 443.2 m (1.282 / 1.302); roof drawn at the 86th-floor setback, 320 m (the floors above are lost into it) |
| Chrysler Building (40.75167 N, 73.97528 W; roof 282 m, spire 319 m: Wikipedia) | 5.36 km | 36.680 / 36.709 (-0.029) | crown 291 m / spire 319 m (-0.562 / -0.259: the needle is thinner than the lidar's 2 m cells); roof tier 233 m / 282 m |
| One Court Square (40.747083 N, 73.94389 W; roof 205 m: Wikipedia) | 6.97 km | 57.177 / 57.098 (+0.079) | 200 m / 205 m (-1.237 / -1.197: 0.040) |
| Williamsburg Bridge (centre 40.71356 N, 73.97197 W: Wikipedia; towers 310 ft = 94.5 m above MHW: NYC DOT) | 3.48 km | 89.347 / 88.964 (+0.383: the mean of 10 tower parts against the span's centre) | 103 m / 94.5 m (-4.051 / -4.242: 0.19) |
| Bronx-Whitestone Bridge (centre 40.80111 N, 73.82917 W: Wikipedia; towers 377 ft = 115 m above MHW: MTA) | 18.36 km | 57.435 / 57.744 (-0.309: the mean of 14 tower parts against the span's centre) | 102 m / 115 m (-0.851 / -0.812: 0.039; the tips despiked) |

Bearings of the buildings agree to 0.03-0.08 degrees (the drawn footprint's centroid against a published point inside a
building 60 to 130 m across); the bridges' "bearing" compares the mean of the tower parts found with the published centre
of the bridge, so it measures which towers were found more than where. Elevations agree to 0.02-0.04 degrees where the
lidar has the top (Empire State mast, One Court Square, Whitestone) and miss by 0.19-0.30 degrees where it does not
(Williamsburg's towers drawn 8.5 m high, Chrysler's needle).

### Known limits of observer mode and the New York region

- **Device frame rates are unverified** (SwiftShader only, about a second a frame here). The JS heap of the Tudor City
  observer URL was measured in headless Chromium on 30 November 2026 (159 MB on the phone's medium tier after the
  airport fields were split; see above). An iPhone has not run this build.
- **The data are of 2013-14**: nothing built since stands in the city (see above). The skyline the owner saw on 24 November
  2026 has more towers than this one, especially in Long Island City, Brooklyn and Hudson Yards.
- **Haze is a parameter, not that evening's weather**: the moonrise presets use 150 km (CHOSEN), the default 60 km. At 60
  km the Moon at the horizon is about 10^-4 of its brightness overhead and shows only once 1-2 degrees up. No METAR drives
  it; the half-risen disc stays pale and low in contrast against the bright sky before sunset either way.
- Terrestrial refraction is fixed at k = 0.13; over cold water at dusk it varies (looming, sinking) and with it the sea
  horizon's place by a few arcminutes.
- City shadows are marched over a 23 m grid: their edges on facades are stepped at that size, and shadows of anything
  within 35 m (across a narrow street) are missed. The cascaded shadow maps do not cover the city (their reach is 2 km
  at most; at 1.5 degrees of Sun a 100 m tower's shadow is 3.8 km long).
- Bridges: spans over water only, decks as 3 m slabs in 30 m blocks, towers where the lidar shows them 25 m over the
  deck and outside every footprint (on the 5 m raster the despiking takes their tips: the Whitestone's towers are drawn
  at 102 m of 115); no cables, trusses or approaches over land.
- 125,203 footprints (23 %) have neither lidar nor NGA heights and are drawn 9 m tall; New Jersey's towers have NGA's
  heights, which are wrong for towers (NGA gives One WTC 183.7 m).
- The despiking (step 1b in bake/skyline.py) drops 14,441 lone 5 m cells 60 m or more above their neighbourhood
  (aircraft on approach to LaGuardia among them) and thin masts and stacks with them outside the 2 m box.
- Facades are one illustrative pattern; no real materials, colours or window layouts; no setbacks finer than the 2 m
  cells and the k-means tiers show (the Empire State's top floors above the 86th are merged into its setback).
- The far field is terrain and land cover only (no buildings beyond the tile: Long Island's and Connecticut's towns are
  their NLCD colour); at 15" its shores are 460 m steps.
- The imagery is summer (NY 2019, NJ 2023) and the two states differ in tone; over the city it shows mostly as streets
  between drawn buildings.
- The Moon's map is one grey band (Clementine 750 nm); the Moon's colour is the model's. Polar rows of the map are noisy
  (no Clementine coverage); they are at the limb only at extreme librations.
- The observer's own building is hidden whole (the part holding the eye); no mullions are drawn.
- LOD changes pop (no blending between levels).


## Aircraft, cockpits and benchmark mode (slice 10, "assets")

### Sources: what was looked for, and what exists

The aim was authored, public-domain aircraft models. Checked on 28 November 2026:

- **NASA 3D Resources on GitHub** (`nasa/NASA-3D-Resources` at `11ebb4ee`, 1,199 files, read without downloading the blobs)
  and **science.nasa.gov/3d-resources** (all 375 entries, listed through the site's own `wp-json/smd/v1/content-list`):
  **no SR-71 and no Cessna 172**. The aircraft there are the X-57 Maxwell (`.glb`, `.vsp3`), the Global Hawk (`.glb`) and
  SOFIA. Both `.glb` files require Draco mesh compression (`KHR_draco_mesh_compression` in `extensionsRequired`), which the
  bake's own reader refuses rather than decode (no new dependencies). The repository's README says "These assets are free
  and without copyright." and links NASA's usage guidelines (www.nasa.gov/nasa-brand-center/images-and-media), which say:
  "NASA content – images, audio, video, and media files used in the rendition of 3-dimensional models, such as texture
  maps and polygon data in any format – generally are not subject to copyright in the United States. You may use this
  material for educational or informational purposes, including photo collections, textbooks, public exhibits, computer
  graphical simulations and Internet Web pages." and "The NASA Insignia, Logotype, identifiers, and imagery are not in the
  public domain." (No NASA insignia is drawn.)
- The Smithsonian's 3D scan of SR-71A 61-7972 (3d.si.edu) exists by report, but every si.edu host answered "Smithsonian
  site temporarily unavailable" (HTTP 403) from here, and it is not a U.S. Government work in the brief's sense; not used.
  sr-71.org (the flight manual's web edition) answered 503. Commercial and hobby models were not considered.
- **Used**: the **SR-71A-1 Flight Manual** (USAF, 31 October 1989, declassified; archive.org item
  `0003756-lockheed-sr-71-03`, marked "Public Domain Mark 1.0"): dimensions (section I, "Dimensions": length 107.4 ft,
  height to the top of the rudders 18.5 ft, span 55.6 ft, reference wing area 1,605 sq ft, tread 16.67 ft), the general
  arrangement (Figure 1-1), the spike schedule ("Spikes": forward to Mach 1.6, then aft about 1-5/8 in per 0.1 Mach, about
  26 in in all), and the forward cockpit's panels (Figures 1-12 and 1-13). **NASA photographs** EC91-0365-7 (head-on,
  Palmdale), EC97-44295-84 (from above), EC97-44295-29 and -100 (images.nasa.gov) for proportions the manual does not give.
  Downloads were kept in a local cache outside git, read with `python3 -I`, `pdftoppm` and Pillow; nothing in
  them was run.

**So the "authored asset" goal was not met**: the SR-71 is **built in code** (`bake/aircraft.py sr71()`) from those
dimensions and photographs, like the Cessna, and baked through the asset pipeline. When a public-domain model appears,
`python3 -I bake/aircraft.py --import model.glb` reads it (own glTF 2.0 reader, tested by a round trip) and the same
simplification, occlusion and format apply.

### The model format and the bake (`bake/aircraft.py`, `web/gfx/model.js`)

| Step | Method |
|---|---|
| Geometry | Lofted sections: fuselage with sharp chines (a soft-max of a superellipse body and a thin wedge), the inboard wing as the chine's extension to the nacelles, nacelles with movable spikes, outboard wings (52.6 degree sweep, biconvex about 3 %), all-moving fins canted 15 degrees inward, gear (nose two wheels, mains three abreast at the published tread) and doors, drag chute. Stations APPROXIMATE (photographs, by eye, within about 0.3 m), marked so in the manifest |
| Moving parts | 16: body, four elevons (cut on a 1.0 m-chord hinge line, CHOSEN), two fins, two spikes, three gear legs, nose and main doors, chute. Hinge lines in the header; the page turns parts about them (Rodrigues) |
| Levels of detail | Edge collapse by quadric error metrics (Garland and Heckbert 1997), never across part or material seams or open boundaries, flips refused: 25,168 / 9,000 / 2,500 triangles; chosen by on-screen size (over 260 px long: level 0, over 90: level 1) |
| Normals | Area-weighted, split at 35 degrees (chines and edges stay sharp) |
| Ambient occlusion | Per vertex, cosine-weighted visibility over 128 directions, each an orthographic height map of 400,000 surface samples (4.4 cm texels); coarser levels take it from the finest level's nearest vertices. Gear down, chute stowed |
| Format SIMACM1 | Header JSON (box, parts, materials, hinges, eye, nozzles), then per level 12-byte vertices (i16 x 3 position, octahedral i8 x 2 normal (Cigolle et al. 2014), u8 occlusion, material, part) and u16 indices |
| Files | `web/aircraft/sr71-8deb6e882301.simacm.bin` 522,852 bytes (697 KB as base64 JSON), `c172-ao-*.bin` 3,728 bytes, `aircraft.json` (sources, terms, dimensions, errors); content-fingerprinted, loaded only when the SR-71 is drawn |

**Dimensions as built against the manual**: length 32.736 m (published 32.736), span 16.947 m (16.947), height to the
fin tips over the wheels' contact 5.651 m (5.639: +1.2 cm), tread 5.081 m (5.081). Length, span and tread match by
construction (they were the inputs), so these errors check the bake, not the shape; the shape's accuracy is the
APPROXIMATE stations' (no three-view with stations was available).

The **Cessna** stays built in code (`layers/aircraft.js`), now with per-vertex occlusion baked by the same method (the
mesh is read from `c172Mesh` through node; the page uses it only if the positions' SHA-256 still matches) and its outside
on the material model below (white paint under a glossy clear coat, aluminium struts).

### Materials (`web/gfx/model.js`, materials section)

A metallic-roughness model in the HDR pipeline's units: GGX distribution (Walter et al. 2007), height-correlated Smith
visibility (Heitz 2014, in Filament's form), Schlick's Fresnel; a clear coat as a second fixed lobe with Kelemen
visibility (Filament 4.9); the environment by split sum with Karis's analytic pre-integrated BRDF (2014) over the sky-view
table above the horizon and the ground at the scene's albedo below, blurred with roughness; specular occlusion from the
baked occlusion (Lagarde and de Rousiers 2014, eq. 9). Sun and Moon are lights through the shared `terrainShadow()`, so
both aircraft receive the cascaded shadows and cast into them. Measured metal F0 (Hoffman 2015): titanium at the SR-71's
ejectors (with ILLUSTRATIVE heat tint), aluminium on gear and struts. Tested in node: GGX integrates to 1, the visibility
term keeps G <= 1, the environment BRDF's scale and bias stay within 1.

The SR-71's look (ILLUSTRATIVE, `aircraft/sr71.js`): black paint (albedo 0.025, roughness 0.52-0.68, a thin rough clear
coat), panel lines every 1.22 m, chordwise corrugation of the inboard wing's upper skin as a normal ripple, red no-step
outlines, the serial 17972 in red on both fins (61-7972, the record aircraft), a white national insignia on the nacelles,
glazing by Fresnel with the V windscreen's centre post and frames. **Afterburner plumes**: a cylinder per engine drawn
additively, each fragment integrating 10 steps through it: an orange core narrowing downstream and shock diamonds spaced by
Prandtl and Pack's relation L = 1.306 D_j sqrt(M_j^2 - 1), with M_j from the nozzle pressure ratio by the isentropic
relation (gamma 1.3); none when the jet is subsonic; 2 + 3 x afterburner cells; brightness falls with the square root of
the air's density (ILLUSTRATIVE; peak about 1,500 cd/m2). The nozzle pressure ratio is a stub (`npr_left`/`npr_right` read
by name when the core has them). Not done: heat distortion, contrails. No glow at Mach 3 (none is visible by day).

### Cockpits (`web/aircraft/cockpit.js`, `panel.js createInstrumentAtlas`)

**One instrument implementation**: the 2D panel's face and needle functions draw each instrument into its own cell of an
atlas texture (sRGB), redrawn and uploaded (`texSubImage2D`) only when its quantised value changes, exactly as the screen
panel redraws. The 3D panel puts each face on a disc 2 mm proud of the panel behind a bezel ring whose lip stands 12 mm
out, under a cover glass that adds the environment by Fresnel (dimmed: the canopy and the pilot hide most of the sky).
Lit by the cockpit's light (a CHOSEN share of the sky and of the Sun's beam, made grey) and at night a dim flood (0.8 lux
on the faces; warm white in the Cessna, red in the SR-71; ILLUSTRATIVE).

- **Cessna 172P**: the six flight instruments, the tachometer and the trim indicator on the airframe's panel face (79 mm
  faces, 95 mm apart), yokes (ILLUSTRATIVE). The core's eye is on the centreline, so the six-pack is centred in front of
  it (in the aircraft it is 0.28 m left, in front of the left seat). 1,292 triangles, 2 draw calls, atlas 1024 x 512
  (2.1 MB, no mipmaps).
- **SR-71**: the centre panel laid out from Figure 1-12 at 0.6 mm per pixel of the 110 dpi scan (0.70 m wide), 0.72 m
  ahead of the eye with its top 0.16 m below it, leaning back 15 degrees; 30 instruments in their figure positions (ADI,
  HSI, triple display indicator, airspeed-Mach, altimeter, IVSI, angle of attack, clock, CIT, CIP, accelerometer, spike
  and forward bypass L/R, trims, RPM, EGT, nozzle, fuel flow and oil L/R, hydraulics), the right side panel (Figure 1-13)
  with fuel quantity and centre of gravity, the glareshield coaming, consoles, the stick. The V windscreen's frames come
  from the exterior model. The view rests 10 degrees down (its instruments are 25 to 45 degrees under the eye line).
  4,542 triangles, 2 draw calls, atlas 1024 x 1024 (4.2 MB).

**Per layout** (unchanged defaults): portrait opens in the eye view with the 2D instruments over the world; cockpit,
chase and eye stay selectable (key C, Menu, View). In the cockpit view the instruments are drawn only in 3D (the
portrait cockpit layout keeps its rectangles, `items3d`), and the runway still stands above the sill on final
(`browser_check.py`). Landscape and desktop keep the 2D row along the bottom (Menu, Instruments off shows the 3D panel
alone). **Look-around**: drag the upper part of the screen (above the boresight) or with the right mouse button: the
head turns up to 135 degrees either way and 55 down to 60 up, and recentres when released; in the chase view the same
drag orbits the aircraft (any azimuth, -5 to 80 degrees up); a double tap recentres. Chase framing per airframe
(`camera.js FRAMING`: 16 m behind the Cessna, 46 m behind the SR-71).

**What the SR-71's faces and effects read** (`aircraft/sr71.js SR71_FIELDS`, by name with fallbacks; each value reports
"snapshot", "derived" or "stub"): `mach`, `keas`, `cit`, `fuel`, `cg`, `gear`, `chute`, and per engine `rpm_`, `egt_`,
`nozzle_`, `afterburner_`, `spike_`, `forward_bypass_`, `npr_`, `fuel_flow_`, `unstart_` with `left` and `right`.
Derived until then: Mach from true airspeed and the ISA speed of sound, KEAS = TAS sqrt(sigma), CIT the stagnation
temperature, spike position from the manual's schedule; the rest are stubs. The faces also use the panel model's
readings (airspeed, altitude, setting, VSI, pitch, bank, heading, trim) and the snapshot's `alpha` and `specific_force_z`.

**TEMPORARY (remove at merge)**: `?visual=sr71` draws the SR-71 on the Cessna's physics (`camera.js scaffoldBody` moves
the eye to the SR-71's pilot and its wheels to the Cessna's contact plane); `?ab=`, `?gear=`, `?chute=` and
`sim.visualStub()` stand in for the physics' afterburner, gear and chute. With `?vehicle=sr71` nothing is moved.

### Benchmark mode (`web/bench.js`, `tools/bench_compare.mjs`)

`?bench=1` or Menu, Graphics, Benchmark. For each tier (low, medium, high) with the governor off, each scenario starts
from a fixed place, draws 60-90 warm-up frames without moving, then measures 300-480 frames while the physics advances a
**fixed number of ticks per frame** under a fixed control law: the frames are the same on every device, whatever its
speed, and the flight's final fingerprint is in the report to prove it. Scenarios (data, `SCENARIOS`): `takeoff`
(roll, rotation, climb, a turn, 40 s at 4x), `final` (one mile out to touchdown), `chase` (outside view at low Sun),
`static` (a still frame: the GPU-bound steady state), `altitude` (20 km up, the aircraft against the sky; the current
vehicle, still, until the SR-71 can climb there). About three minutes on a device holding 60 fps; longer when slower.

Per frame: the animation-frame interval; main-thread parts (`step`, `streaming` (imagery and objects' prepare), `prepare`
(sky, terrain, clouds, water), `shadows`, `submit` (scene), `post`, `panel`, `hud`; `extension` is not exercised: the
Tape autopilot is not flown in the benchmark); GPU time from `EXT_disjoint_timer_query_webgl2` when the browser has it
(desktop Chrome; **iOS Safari does not**: the report says `gpuTimer: false`); draw calls and vertices from the page's own
counters. Per tier and scenario: median, p95, p99, max, frames over 16.7 ms and over 33.3 ms (+1 ms tolerance), the five
worst frames with their three largest parts. Device facts: user agent, devicePixelRatio, screen, canvas and scene size,
MAX_TEXTURE_SIZE, the unmasked renderer string when exposed, float targets, MSAA, cores, memory hint, and GPU memory by
the page's own accounting (textures, renderbuffers, buffers from the formats it asked for; not what the driver adds).

Output: the summary on screen (portrait-friendly, for a screenshot), the JSON (schema `sim-bench/1`) copied to the
clipboard (or with Copy JSON) and offered as a download, and a one-line verdict per tier: "holds 60 fps" (every
scenario's p95 within 16.7 ms + 1), "near 60 fps" (medians within, p95 under 25 ms), "about 30 fps", "under 30 fps".
`node tools/bench_compare.mjs before.json after.json` prints each statistic's change, warning when the devices or the
flights differ. Quick runs: `&benchTiers=low,high&benchFrames=20`.

**Sample from this machine (software rendered: ANGLE on Mesa llvmpipe, headless Chromium, 393 x 852 at DPR 3, 20
measured frames per scenario: not a device)**: low tier median 417-633 ms, high 933-6,583 ms; GPU timer present;
134 MB (low) and 318-321 MB (high) of GPU memory by the page's accounting; high on final 197 draw calls, 19.0 million
vertices a frame. **Device frame rates remain unmeasured**: this mode is how they get measured.

### Budgets in the gate (`budget_check.py`, `budgets.json`)

Without a GPU the gate checks counts: on final 1,460 m out by day at 1280 x 800, for the Cessna in the cockpit view and
the SR-71 in the chase view (TEMPORARY `?visual=sr71`), per tier, after streaming settles: draw calls and vertices of
one frame, GPU memory by the page's accounting, the aircraft's triangles and draw calls. Limits are the counts recorded
on 28 November 2026 plus 3 % (CHOSEN for streaming's run-to-run differences); a count over its limit fails the gate with
its name. First limits (measured): Cessna cockpit low 37 draw calls, 1.81 M vertices, 138.8 MB; medium 126, 6.55 M,
229.3 MB; high 212, 18.07 M, 316.5 MB; aircraft 7,780 triangles, 4 draw calls. SR-71 chase low 34, 1.86 M, 137.2 MB;
medium 127, 7.22 M, 227.7 MB; high 221, 19.14 M, 314.9 MB; aircraft 25,168 triangles, 1 draw call.

### What the aircraft cost (counted)

| | triangles (levels) | draw calls | GPU memory |
|---|---|---|---|
| Cessna exterior | 6,488 | 2 (+1 per shadow cascade) | 0.16 MB vertices + 3.7 KB occlusion |
| Cessna cockpit, WebGL desktop | 875,071 including shell | 2 (opaque, glass) | atlas 139.8 MB, geometry and uniform buffers 28.2 MB |
| SR-71 exterior | 25,168 / 9,000 / 2,500 by screen size; shadow pass level 1 | 1, plumes +1 each with afterburner, +1 per shadow cascade | 0.52 MB (all levels) |
| SR-71 cockpit | 4,542 | 2 | atlas 4.2 MB, 0.19 MB geometry |

The desktop C172 keeps the same model across world tiers. The 1280 × 800 WebGL budget run with the detailed cockpit measured 366 / 453 / 551 MB for the whole scene on low / medium / high. The cockpit has a separate depth buffer, with MSAA up to 2.1 million pixels on supported desktop hardware. The atlas redraws only changed cells.

### Known limits of this slice

- The SR-71's shape is APPROXIMATE (photographs, no three-view with stations); the inboard wing is the chine's extension,
  not a separate surface; the elevon and fin travel are CHOSEN; there is no landing light, no navigation lights.
- No heat distortion or contrails; the plume's NPR and colour are stubs; the paint has no decals beyond the serial,
  insignia and no-step lines; panel lines are a regular grid, not the aircraft's.
- Cockpits: switches, levers and placards are not modelled; the Cessna has no seats, doors' handles or compass; the SR-71
  has no canopy rails or mirrors; no shadows inside the cockpit (the light is a share of outside light).
- The 2D strip in portrait (eye view) shows the Cessna's airspeed arcs on the speed tape whatever the airframe.
- Benchmark: the Tape autopilot (the "extension" part) is not exercised; observer mode is not benchmarked; GPU time is
  absent on iOS Safari.

## The continental world (slice 11, "conus")

Ground everywhere in the conterminous US, always present under and around the regions, for an SR-71 at Mach 3.2 and
80,000 ft as much as for the Cessna on final. Each statement below is marked MEASURED (a number from a run named here),
DERIVED (computed from sources), CHOSEN (a judgement) or ILLUSTRATIVE (not data).

### Tile scheme and why

One addressing scheme for terrain, colour, night lights and water: a geographic quadtree (plate carree on WGS-84):
level z has 2^(z+1) x 2^z tiles of 180 / 2^z degrees, x east from 180 W, y south from 90 N (world/tiles.js,
bake/tiles.py). DERIVED distortion over CONUS: a texel's east-west size is 0.912 of its north-south size at 24.5 N and
0.653 at 49.4 N; its area changes by at most 1.41 over CONUS. Web Mercator's scale changes by 1.000 / 0.910 = 1.10 at
24.5 N to 1.54 at 49.4 N (area 1.21 to 2.36: a ratio of 1.95 across CONUS) and it cannot hold the poles or a
level-0 pair of hemispheres; the geographic grid keeps tile edges on meridians and parallels, which the sources (ETOPO,
Blue Marble, GIBS's EPSG:4326 matrices) already use, so no resampling across projections in the bake. Imagery tiles
256 px (240 + 8 px gutter), terrain 65 x 65 posts (24-bit lossless WebP heights above the ellipsoid, h = v / 4 - 1000 m),
night 128 px grey (4 px gutter); water is the colour tiles' alpha (binary, lossless).

### The pipeline (bake/pipeline.py)

    python3 -I bake/pipeline.py conus [--terrain-depth 7] [--color-depth 11:7,12:5,*:4] [--aux-depth 7] [--physics-step 30]
                                      [--publish terrain:7,night:6,color11:7,color12:5,color*:4] [--physics-publish 180]
                                      [--publish-only]
    python3 -I bake/pipeline.py region KBAB [--size 0.25] [--step 1]

Stages are functions of cached inputs (bake/cache.py: downloads kept under `bake/inputs/` with a provenance
`.src.json`, outside git; stage outputs named by the hash of code version, parameters and input fingerprints). Outputs
are content-addressed. `conus` writes the tile tree (`bake/inputs/conus-tree/`, every tile its own file, 26 minutes on
this machine, MEASURED) and the published copy `web/world/conus/` (bake/conus_pack.py: packs of about 1.5 MB plus one
index per layer, docs/serving.md). `region <FAA id>` (bake/region.py) bakes a flyable region for any US airport: the 1"
SIMTILE1 physics tile from USGS 3DEP, FAA NASR runways and aids, FAA Airport Mapping surfaces where published, NAIP
photo pyramid, NHD water, TIGER roads, NLCD land cover; no lidar. Checks: `bake/verify.py` runs `bake/verify_conus.py`
(hashes of every index and tile, heights at published points, edge-post seams, water and night at known points, the
physics tile, and the regions' runways, thresholds and photo registration).

### Sources (all US Government public domain or released under CC0; terms verbatim in `web/world/conus/manifest.json`)

| Data | Product, publisher, date | Terms |
|---|---|---|
| Terrain, geoid | ETOPO 2022 15" Global Relief Model v1 (30" and 60" surface, EGM2008 geoid grid), NOAA NCEI, released 2022-10, doi 10.25921/fd45-gt74 | NOAA: "not subject to copyright protection in the United States ... Creative Commons Zero 1.0" |
| Colour by month | Blue Marble: Next Generation base map, monthly 2004, 500 m (NASA Earth Observatory; Stockli et al. 2005) | NASA Images and Media Usage Guidelines; credit "NASA Earth Observatory" |
| Night lights | VIIRS VNP46A2 gap-filled BRDF-corrected DNB radiance via NASA GIBS, 2025-11-12, -19, -26, 2025-12-03, -10 (per-pixel median) | GIBS acknowledgement (in the manifest) |
| Water | MODIS/SRTM water mask MOD44W, 250 m, via NASA GIBS; ETOPO below -100 m forced to water | GIBS acknowledgement |
| Beale region | USGS 3DEP 1 m and 1/3"; NAIP California 2022 (0.6 m, July 9 and 21); FAA NASR cycle 29 Oct 2026; NHD; TIGER 2025; NLCD 2025 | public domain |

Refused or unavailable hosts (each tried on its official address): eoimages.gsfc.nasa.gov (TLS reset); GMTED2010 at
edcintl.cr.usgs.gov (HTTP 403; ETOPO 2022 used instead); neo.gsfc.nasa.gov and visibleearth.nasa.gov (redirect to
science.nasa.gov; the Blue Marble files came from assets.science.nasa.gov, the links NASA's own page gives); LAADS
VNP46A4 downloads (303 to an Earthdata login; GIBS's published layer used); the usgs-landsat S3 bucket (403; no Landsat
level); the NAIP ImageServer answered 502 at times (retried). FAA Airport Mapping has no surfaces for BAB.

### Light and colour

Blue Marble's sRGB decoded to linear is taken as visible reflectance and mapped 2c / (1 + c) (CHOSEN; bake/conus.py
bmng_albedo). Near a region the base's colour is matched to the region's photo at its edge (bake/conus.py
seam_correction: per channel, NAIP albedo over the region's outer 6 km against Blue Marble August there), split as a
square root on each side: the base fades the match out over 60 km outside, the photo takes the inverse within 6 km
inside. The ground of the base is lit by its own Sun (the transmittance table at its own height and Sun angle) and the
sky of its own Sun altitude at sea level (the light model tabulated by Sun altitude), not by the eye's light: from 24 km
the eye's Sun is nearly the one above the atmosphere. Night: VIIRS DNB band radiance to luminance with CIE illuminant A in
a 505-890 nm band and a 0.90 transmittance: 1 nW cm-2 sr-1 = 1.14e-3 cd/m2 (DERIVED, world/nightlights.js, tested), the
same scale as the regions' photometric lights; GIBS's colour map saturates at 38.2 nW cm-2 sr-1 (0.043 cd/m2), so city
cores are flat. Months: of the two composites around the date (each stands for mid-month) the one published deeper.
Where a colour texel is magnified, fields and woods at a third and a ninth of a texel are ILLUSTRATIVE noise.

### Streaming

One scheduler (world/stream.js) for the base's tiles and the regions' NAIP tiles: `want(id, priority, job)` every
frame; stale wants cancelled (fetch aborted, decoded data dropped); loads started by priority up to a cap in flight;
decode off the main thread (fetch, SHA-256 check, createImageBitmap); uploads by priority within a per-frame budget (at
least one); worst upload over the last 240 frames shown in `?fps=1` with in-flight, decoded, uploaded and cache fill.
Priorities: the level 0-1 roots always, then the view's missing tiles by need (parent's texel over the pixel footprint),
then the selection for the eye 4 s and 15 s ahead along its velocity (at Mach 3.2: 4 and 15 km of track). Level of
detail: CDLOD (Strugar 2009) with ranges from screen-space error at the frame's own field of view (a 2-degree telephoto
refines 30 times farther), morph over 1.4-2 ranges, neighbours within one level, skirts, newly refined nodes fade in over
350 ms; horizon culling (Ring 2013) and frustum culling; a node cap per tier (tau grows until the selection fits). What
is not in is drawn from the nearest resident ancestor: no holes (MEASURED below). Caches bounded: CPU pack cache 16/24/48 MB
(low/medium/high), GPU arrays in the table below, least recently used out, never one used this frame.

### Frames, precision and depth

Positions are camera-relative: node vertex positions relative to the node centre in an RGBA32F texture, the centre
minus the eye in double precision on the CPU (MEASURED in test: under 1 cm). Near a region (150 km, 10 km hysteresis)
the scene stays in the region's frame (everything before this slice unchanged); elsewhere a floating frame re-anchored
every 30 km. Depth (CHOSEN after the numbers, test/conus.test.mjs): two frusta with 24-bit depth, a far pass for the base
and the far cloud deck from 0.97 of the split to the horizon, then the near pass as before; above 1,500 m AGL the near
plane moves out to min(10 km, 0.35 (AGL - 600 m)) and the aircraft is drawn with its own near-1 m projection in front.
DERIVED resolution: far pass 0.24 m at 600 km from 87 km; near pass 2 cm at 50 km with the near plane at 8.9 km; a
single 1 m to 900 km frustum would resolve 48 km at 900 km and 150 m at 50 km. Logarithmic depth was not used (it
disables early depth on the tile-heavy far pass and needs every shader to write depth). Seen from 85,000 ft and in a
2-degree telephoto at the horizon: no depth fighting seen (shots, below).

### Sky from altitude

The Rayleigh density follows the 1976 standard atmosphere above 15.9 km (0.0383 of sea level at 24 km); the sky and
aerial tables are centred on the eye's own horizon (Hillaire 2020): the bright limb is resolved and the zenith darkens
(MODEL, tested against an analytic single-scattering estimate: 34 cd/m2 at the zenith from 24 km with the Sun 45 degrees
up, under 3 % of sea level's). Aerial perspective reaches 2,500 km from 8 km up (to the horizon at 570 km and beyond);
its slices stop at the sea-level sphere (a slice marching through it washed the far ground white). The exposure meter
counts the air's own light below the horizon from above 3 km.

### Clouds from above

A far cloud deck beyond the volumetric clouds' 60 km, out to the horizon, driven by the same parameters (coverage,
base, top), lit as a two-stream slab, casting the shadows the ground reads from the same plan. Design note, not built:
NOAA GOES-East/West ABI level-2 cloud products (the clear-sky mask and cloud-top height; their resolution, cadence and
distribution were not checked here) could set the deck's coverage map and tops per tile; the deck's plan is already a texture
lookup, so the change is its source.

### Budgets (MEASURED, 2026-11-28)

| | before (master) | after |
|---|---|---|
| GPU memory, Cessna on final, page's own accounting (budget_check.py): low / medium / high | 138.84 / 229.34 / 316.53 MB | 138.80 / 228.95 / 315.79 MB |
| Draw calls, same views | 37 / 126 / 212 | 39 / 128 / 214 |
| Vertices, same views | 1.81 / 6.55 / 18.07 M | 1.82 / 6.57 / 18.08 M |
| Site published (pack_text.py): files, bytes | 169, 75,346,421 | 239, 109,622,797 (+34.3 MB) |

How memory is not raised: the photo array the regions' NAIP tiles and the base's colour share is the tier's imagery
layers less 8; in a region's frame the base holds at most 12 of them and the regions' photo plan leaves those 12 free,
so the photos' budget is the tier's imagery layers less 24 (high 232, medium 72, low 40 planned tiles, against 252, 92
and 60 before: the cost of not raising GPU memory, paid by the photo cache), and the base keeps small arrays of its own (44 nodes, 48 terrain, 16 night; night tiles are fetched only when the lights are on);
away from regions its arrays are made again at the tier's size (low 128 nodes / 128 terrain / 48 night, medium the
same, high 384 / 384 / 192), and it may use the whole photo array (the region's photos are not drawn there). At 80,000
ft on the high tier the base holds 6.7 MB of node positions, 13.0 MB of heights and normals, 4.1 MB of night tiles and
up to the photo array's 248 layers (86 MB, the same array as before). Frame times on devices: not measured (the
counts above are from SwiftShader).

Downloads (MEASURED in headless Chromium): Westchester's first frame needs what it needed before (the region's 1.93
MB of data) plus the code; the base's manifest (65 KB) and its first packs follow asynchronously (+1.0 MB over the
settled final view). The base-only place (`?place=conus`): 217 KB of data before its first frame (the 600" place tile,
the manifests) and 1.05 MB of code; its first ground needs the manifest, three indexes and three level 0-3 packs, 1.06
MB more.

### Checks (MEASURED; not in the gate unless said)

- Gate: node tests (test/conus.test.mjs: addressing round trips, distortion, ECEF round trips under 1 mm to 600 km,
  node positions under 1 cm, LOD wide and telephoto, culled children never hold up refinement, no level jumps between
  neighbours, scheduler order for a Mach 3.2 track, upload budget, cancellation, bounded caches, frame chooser, aerial
  range, horizon dip, depth resolution, night-light conversion, the 24 km zenith, the geoid, and the SR-71's ground from
  the coarse physics tile at Denver and Salina) and `bake/verify_conus.py`.
- Horizon dip from 85,000 ft over Beale, sea horizon to the west (landmarks_conus.py): drawn 4.8083 degrees against
  4.8087 from WGS-84 geometry with the page's refraction k = 0.13 (the sphere's formula: 5.159 geometric, 4.813 with k);
  error under one pixel of a 2-degree view (0.0025 degrees).
- Ten (eleven) lakes from 85,000 ft over Beale, the base's water drawn alone against their centroids from the baked mask
  by independent geodesy (landmarks_conus.py): across the line of sight 63 to 878 m (median 246 m, under one 650 m colour
  texel) for ten; Walker Lake 1,511 m (the Wassuk Range hides its western shore from this eye: the drawn blob is cut).
- No holes (holes_conus.py, the base drawn flat green, every pixel below the sea horizon checked): 8 random views from 300 m to
  26 km, 2 to 90 degree fields: none uncovered 0.4 s after a move or settled, except the page's first view before the base's
  manifest and roots had arrived (whole frame, 0.4 s after load).
- Beale (verify_conus.py): runway 15/33 12,001 ft between NASR's ends against NASR's 12,001 ft; true course 161.35 deg
  against NASR's alignment 161; thresholds 115.2 and 107.2 ft in the 3DEP tile against NASR's 112.7 and 105.1 ft; photo
  registration at threshold 33: 3.29 m (0.53 across, -3.25 along).
- Westchester on final at noon (shots_approach.py's frame), this branch against master's code before the merge: mean
  absolute difference 0.44 of 255, 0.45 % of pixels over 8, all on the horizon line (the base now fills it).

### Known limits

- Colour is 650 m (November) to 5 km (other months but December): blurry below about 30 km; terrain posts 2.4 km
  (level 7). The tile tree goes no deeper than the published copy except by month (a deeper tree for `?tiles=` needs a
  higher-resolution source than ETOPO's 30" and Blue Marble's 500 m).
- City lights saturate at 38.2 nW cm-2 sr-1 (GIBS's colour map): metropolitan areas are flat; at night they read grey
  (the eye's rod shift at 0.04 cd/m2).
- Low Sun from altitude: the air's light outshines the ground (physically so in the model: 1,456 cd/m2 of path light
  against 52 cd/m2 of ground at 20 degrees down from 24 km with the Sun 0.4 degrees up), so the ground is a pale veil.
  Pre-dawn from 26 km the sky reads grey (the exposure follows the twilight light at the level; NOT fixed).
- The water mask's coastlines step at 650 m texels in the colour tile's alpha (blocky at 30 km and below).
- The base's first view (a fresh page at `?place=conus`) has no ground until its manifest and roots arrive.
- Region's colours against the base: the hand-off is matched in the mean only; NAIP's July California is golden where
  Blue Marble's November is green.
- Frame times on a phone: not measured.


## Starting on final

`sim_init_airborne` starts the core in flight (`Spawn::Airborne`): a new export with its own return code in the
schema. The log's spawn line records it (`spawn airborne <lat> <lon> <heading> <height> <speed>`), so native
replay re-flies an approach bit for bit. The core's snapshots are relative to the ground under the spawn point;
the scene stays anchored at the runway 16 threshold, and `world.js relate` maps one local frame into the other.

**The Cessna starts established** (`web/spawn-trim.js establishFinal`, `flySettle`; `test/spawn-trim.test.mjs`). The
core starts an airborne aircraft level at zero angle of attack with the flaps up, and takes no pitch, flight path or
flap position. So the flight begins about 400 m further out and 15 m above the glide path, and for its first twelve
seconds a small autopilot holds a pitch attitude, runs the elevator's force into the trim, keeps the wings level, the
heading and the ball, while the flaps run to 20. Those seconds are flown before the first frame and are ordinary rows
of the log (at most 120), so a replay flies them again and matches; the page's Replay skips past them. The pitch, the
power and the spawn speed that end them at 65 KIAS on the published glide path with the speed steady are solved with
the core (a fixed Newton step from sensitivities measured on it; one or two trials of twelve seconds, about 0.25 s
each on a desktop). MEASURED at HPN 16, 6 km out: 65.0 KIAS, path -3.00 degrees, pitch -3.1, 360 ft/min, 1,550 rpm,
throttle 0.304, trim -0.041, within a foot of the glide path; then, hands off for 60 s with the pedals left where
the settle had them, path -2.99 to -2.85 degrees, 64.7 to 65.0 KIAS, pitch within 0.2 degrees, within 7 ft of the
glide path. CHOSEN: flaps 20 (the last notch is the pilot's on short final) and 65 KIAS. A link made before this (its
flight began level at the point itself) still opens as that flight (`test/flight-page-link.test.mjs`). The SR-71's
start is unchanged.

## The SR-71A

A second vehicle, built from public sources and checked against them. **Fly it:** `web/index.html?vehicle=sr71`
(served as usual). It starts parked on HPN 16 with 45 000 lb of fuel; **F** starts it cruising at Mach 3.0 and
75 000 ft (`?vehicle=sr71&start=final` does the same). Keys as the C172 (arrows: stick, A/D: rudder,
**W/S**: both throttles, past 70 % is afterburner, [ ]: trim, B: brakes) plus **G** gear, **K** drag chute
(again: jettison), **H** SAS on/off, **U** an unstart test of the left inlet, **N** the inlet restart switch, and
**Q** the autopilot (heading hold, plus Mach hold when supersonic or pitch-attitude hold when not; the stick
moves its targets). The C172 instrument panel is switched off; the SR-71's indications are drawn as text
(Mach, KEAS and altitude from the pitot and static pressures as the triple display does, g, power and
afterburner, CIT, CIP, inlet state, spike position, fuel and flow, c.g. against its target, gear, chute, and any
limit exceeded). The 3D aircraft drawn is still the C172's (the model belongs to the renderer, not to this work).
The default page, its C172 and its two reference fingerprints are unchanged.

### What is modelled

- **Kernel: bodies whose mass changes.** The integrated state carries *stores* (fuel per tank, engine spool), so
  mass, c.g. and inertia follow fuel within each RK4 step. Convention, stated in `kernel/src/step.rs`: thrust
  already contains the momentum flux through the engines, so there is no `v dm/dt` term; jet damping, `dI/dt` and
  the motion of the c.g. through the structure are neglected (Zipfel; Stevens and Lewis section 1.7). Inertia is
  `Principal` (the C172, same arithmetic as before) or `Symmetric { xz }`. `kernel/tests` checks a tug against
  the rocket equation (5e-13), a dump that leaves the velocity unchanged, a tumbler with `Ixz` that conserves
  momentum and energy, and that the fingerprint covers the stores.
- **1976 US Standard Atmosphere** to 86 km (`core/src/air.rs`): geopotential layers, Sutherland viscosity,
  total temperature and pressure, the Rayleigh pitot, a winds hook. Against NOAA-S/T 76-1562 Table I: worst
  0.001 K and 7e-5 in pressure. The C172 keeps its own atmosphere bit for bit.
- **Aerodynamics** (`core/data/sr71/aero.txt`): the linear derivative model identified in flight by Moes and Iliff
  (NASA/TP-2002-210718), Mach 0.6 to 3.2 (held below 0.6), in cited tables interpolated by monotone cubics, with ground effect and
  gear and chute drag.
- **Propulsion** (`core/src/sr71/propulsion.rs`, `propulsion.txt`): two J58s as a one-dimensional cycle (corrected
  airflow, turbine temperature, afterburner, nozzle) behind a mixed-compression inlet with spike and bypass
  schedules, calibrated to the published thrust and fuel flows. Unstart is a discrete state machine: an unstart
  (commanded, or from Mach, sideslip or angle of attack), spill drag at the nacelle, the crosstie that unstarts the
  other inlet above Mach 2.3, restart and recovery.
- **Fuel and c.g.**: six tanks (eight cells) at the manual's capacities and stations, a zero-fuel mass and inertia
  from TP-2002, and automatic sequencing that steers the c.g. from 20 % MAC subsonic to 24.5 % supersonic.
- **Gear, brakes, drag chute** (fails above 210 KIAS), **limits** (Vh and VL from figure 5-3, Mach 3.2, CIT 427 C,
  load factor by Mach and weight, angle of attack, altitude), and a judge that fails the structure at 1.5 times
  the limit load factor.
- **SAS and autopilot as a Tape extension** (`tape/sr71.tape`): pitch, roll and yaw dampers (yaw with lateral
  acceleration feedback), heading hold by bank (30 degrees), pitch-attitude hold, Mach hold by pitch, and the
  manual's 450 KEAS climb schedule. Its state is passed in and out with each call, so the simulator records
  only the surfaces it flew and the flight replays without the extension. A JavaScript twin
  (`tape/sr71-flight.ts`) and a Rust twin (`core/tests/sr71/law.rs`) agree with it to the bit: 3 900 of 3 900
  calls in flight, and the 300 calls recorded in `tape/sr71-law.json` replayed by both.
- **Call rate**: 30 calls a second, every 4 ticks of simulated time. Measured (`sas_call_rate`): the SAS-on Dutch
  roll at Mach 3 is 1.65 rad/s, damping 0.389 at 30 Hz, 0.385 at 15 Hz and 0.380 at 10 Hz, so 30 Hz has a wide
  margin. A call costs 70 to 170 microseconds in Node, varying from run to run (0.2 to 0.5 % of real time at 30 Hz). In the page the call
  is asynchronous (it answers on a microtask), so a per-tick call is not possible there anyway; the page holds the
  tick the law was asked for until it has answered and then flies its answer for those four ticks, as
  `tape/sr71-flight.ts` does, so the law runs at 30 Hz of simulated time whatever the frame rate
  (`test/flight-page-sr71-takeoff.test.mjs`: the same take-off at 60, 15 and 10 frames per second).
- **Rotating on the keys**: the nose-up key's throw is 0.40 of the stick for this aircraft (`web/pilot.js` `YOKES`).
  It rotates about the main gear with the pitch rate still growing and the tail meets the runway near 0.205 rad; at
  the full throw no release saves it. At 0.40 the key can be held from 180 to 230 KIAS until the wheels leave the
  ground (most pitch on the ground 0.18 rad; lift-off at 235 to 275 KIAS).
- **Host**: the vehicle is chosen through the FFI (`sim_vehicle`, `sim_sr71_start`, `sim_step_controls`);
  snapshot **schema 5** adds `vehicle`, `mach`, `total_temperature`, `equivalent_airspeed`, `calibrated_airspeed`,
  `load_factor`, CIT and CIP per side, fuel per tank, total and flow, `cg_mac`, `mass`, power, afterburner, thrust,
  inlet state, spike and bypass per side, the inlet/engine/nozzle force shares, `gear`, `chute` and the `limits`
  bits (named in the schema). Log format **simlog 3** adds `vehicle`, `fuel` and `power` lines and layered terrain
  (`terrain layered <tiles> <metres>`); format 2 logs still read and replay. Terrain is a chain: the tile, else a
  coarse tile, else level ground (`sim_terrain_coarse_tile`, `sim_terrain_outside`), so Mach 3 can leave the 25 km
  tile.

### Sources

Obtained and read (copies kept outside the repository):

| Document | Used for |
|---|---|
| Moes and Iliff, NASA/TP-2002-210718, *Stability and Control Estimation Flight Test Results for the SR-71 Aircraft With Externally Mounted Experiments* (2002), https://ntrs.nasa.gov/citations/20020057965 | Aerodynamic derivatives, reference geometry, inertia against weight, static margin |
| Moes et al., NASA/TM-1998-206565, *Flight Stability and Control and Performance Results from the Linear Aerospike SR-71 Experiment (LASRE)*, https://ntrs.nasa.gov/citations/19980217098 | Transonic excess thrust |
| Conners, NASA TM-104330, *Predicted Performance of a Thrust-Enhanced SR-71 Aircraft with an External Payload* (1997), https://ntrs.nasa.gov/citations/19970019923 | Climb on the 450 KEAS schedule |
| Corda et al., NASA/TP-2000-209023, *The SR-71 Test Bed Aircraft: A Facility for High-Speed Flight Research*, https://ntrs.nasa.gov/citations/20000064011 | The 1.5 factor of safety between limit and ultimate load |
| Merlin, AIAA 2009-1522, *Design and Development of the Blackbird: Challenges and Lessons Learned*, https://ntrs.nasa.gov/citations/20090007797 | Cruise fuel flows and specific range |
| Kloesel, Ratnayake and Clark, *A Technology Pathway for Airbreathing, Combined-Cycle, Horizontal Space Launch Through SR-71 Based Trajectory Modeling*, https://ntrs.nasa.gov/citations/20110013567 | J58 thrust |
| Berry, Mallick and Gilyard, *Handling Qualities Aspects of NASA YF-12 Flight Experience* (NASA CP-001), https://ntrs.nasa.gov/citations/19770011063 | Dutch roll SAS off and on, unstart transient (YF-12, not SR-71) |
| Albers and Olinger, *YF-12 Propulsion Research Program and Results* (CP-001), https://ntrs.nasa.gov/citations/19770011073 | Inlet restart time |
| Reukauf and Burcham, *Propulsion System/Flight Control Integration for Supersonic Aircraft* (CP-001), https://ntrs.nasa.gov/citations/19770011066 | The spike's 15 in restart excursion |
| Powers, NASA TP-1107, *Phugoid Characteristics of a YF-12 Airplane With Variable-Geometry Inlets Obtained in Flight Tests at a Mach Number of 2.9* (1977), https://ntrs.nasa.gov/citations/19780004157 | Short period and phugoid (YF-12) |
| NOAA-S/T 76-1562, *U.S. Standard Atmosphere, 1976*, https://ntrs.nasa.gov/citations/19770009539 | The atmosphere and its test table |
| T.O. SR-71A-1, *SR-71A Flight Manual* (Issue E, 31 Oct 1986, change 2, 31 Jul 1989), scan at https://archive.org/details/0003756-lockheed-sr-71-03 | Tanks and capacities, c.g. path, limits (figures 5-3, 5-4), procedures, take-off, approach |

**Provenance of the flight manual:** the scan is an individual's upload to archive.org, not an official
release. Its content agrees with the NASA reports where they overlap (tank total 80 280 lb against NASA's
"80 000"; surface travel limits), but it is not authenticated. Its appendix (the performance charts) is not in
the scan, so cruise and range figures come through Merlin's paper, which quotes them.

### Validation

`cargo test --release --test sr71_validation -- --nocapture` prints every row. Each row declares its expected
outcome in the code. PASS means within tolerance of an independent figure. CALIBRATION means the model was tuned
to that figure, so it is not evidence. MISS means outside tolerance, kept in the table on purpose.

| Item | Published | Modelled | Tolerance | Outcome | Source |
|---|---|---|---|---|---|
| c.g., full fuel (141 000 lb) | 19.5 % MAC | 19.52 % | 0.3 | CALIBRATION | T.O. fig 1-33 |
| c.g. at 118 000 lb | 24.4 % | 24.35 % | 0.6 | PASS | T.O. fig 1-33 |
| c.g. at 90 000 lb | 24.6 % | 24.25 % | 0.6 | PASS | T.O. fig 1-33 |
| c.g. moves aft per 5 000 lb after tanking | about 1 % | 2.0 % | 0.3 | MISS | T.O. sec. II |
| CIT on the 427 C line, worst of 3 points | 0 C | 1.8 C | 2 C | CALIBRATION | T.O. fig 5-4 |
| Cruise fuel flow, Mach 3.0, 100 000 lb | 38 000 lb/h | 37 846 | 3 % | CALIBRATION | Merlin |
| Cruise fuel flow, Mach 3.15, 100 000 lb | 36 000 lb/h | 36 813 | 5 % | PASS | Merlin |
| Best specific range, Mach 3.2 | 54.1 nmi/1000 lb | 42.5 / 51.0 / 67.9 at 120 / 100 / 75 klb | brackets it | PASS | Merlin |
| Cruise fuel flow, standard +10 C | 44 000 lb/h | 38 349 | 10 % | MISS | Merlin |
| Cruise fuel flow, standard -10 C | 35 000 lb/h | 36 999 | 10 % | PASS | Merlin |
| Dutch roll, Mach 3, SAS off: frequency | 1.00 rad/s | 1.071 | 15 % | PASS | CP-001 (YF-12) |
| Dutch roll, SAS off: damping | 0.06 | 0.008 | 0.06 | PASS | CP-001 (YF-12) |
| Short period, Mach 2.9: frequency | 1.17 rad/s | 1.059 | 15 % | PASS | TP-1107 (YF-12) |
| Short period: damping | 0.145 | 0.106 | 0.05 | PASS | TP-1107 (YF-12) |
| Dutch roll, SAS on: frequency | 1.36 rad/s | 1.650 | 25 % | CALIBRATION (gains) | CP-001 (YF-12) |
| Dutch roll, SAS on: damping | 0.43 | 0.390 | 0.15 | CALIBRATION (gains) | CP-001 (YF-12) |
| J58 sea-level static thrust, max afterburner | 32 000 lbf | 31 886 | 3 % | CALIBRATION | Kloesel et al. |
| Approach angle of attack, 175 KIAS, 10 000 lb fuel | 10 deg | 11.7 | 1.5 deg | MISS | T.O. fig 2-17 |
| Iy / Iz at 140 000 lb | 1.83e6 / 2.07e6 slug ft2 | 1.807e6 / 2.067e6 | 3 % | CALIBRATION | TP-2002 fig 7 |
| Iy / Iz / Ix at 100 000 lb | 1.33e6 / 1.55e6 / 0.235e6 | 1.375e6 / 1.614e6 / 0.242e6 | 8 / 8 / 10 % | PASS | TP-2002 fig 7 |
| Unstart: deceleration in the first second | 0.2 g | 0.205 | 0.05 g | CALIBRATION | CP-001 fig 4 (YF-12) |
| Unstart, SAS on: peak roll / yaw rate, sideslip | 12 deg/s / 3.5 deg/s / 1.3 deg | 3.6 / 1.2 / 0.54 | 50 % | MISS (all three) | CP-001 fig 4 (YF-12) |
| Restart captured after | 0.5 s | 0.53 | 0.05 s | CALIBRATION | NTRS 19770011073 |
| CIP after an unstart at Mach 3.2 | falls toward 4 psi | 6.1 psi | 25 % | MISS | T.O. sec. III |
| Phugoid period, Mach 2.9, 72 000 ft | 151 s | 157 | 20 % | PASS | TP-1107 (YF-12) |
| Static margin, Mach 3.2, c.g. 25 % | slightly positive (about 2 %) | 2.1 % | 2 % | PASS | TP-2002 p. 6 |
| Subsonic neutral point (Mach 0.6) | forward of 25 %, aft of the 22 % limit | 22.0 % | 1.5 % | PASS | TP-2002 fig 16b, T.O. sec. V |
| Lift-off at 100 000 lb | 210 KIAS | 228 (after 4 211 ft, 8.2 deg) | 10 % | PASS | T.O. fig 2-6 |
| Excess thrust, level, 30 000 ft, Mach 1.1 | 7 000 lbf | 6 589 | 25 % | CALIBRATION | TM-1998-206565 fig 11 |
| Transonic acceleration, 25 000 ft, 140 000 lb: fuel / time / distance | 5 500 lb / 3.6 min / 36 nmi | 3 383 / 2.44 / 37.9 | 15 % | MISS / MISS / PASS | T.O. fig 2-7 |
| Angle of attack in a 45 deg turn, Mach 3.0 | within 8 deg | 6.3 (radius 43.6 nmi) | | PASS | T.O. sec. V |
| Mach 0.75 / 25 000 ft to Mach 3 / 70 000 ft | 18.6 min | 19.5 | 20 % | PASS | TM-104330 fig 10 |
| Climb fuel, Mach 1.25 / 30 000 ft to Mach 3 / 70 000 ft | 22 000 lb | 20 326 | 30 % | CALIBRATION | Merlin |

Calibrated (the rows marked so, and): the tank stations and their vertical spread (to the c.g. path), the J58
corrected airflow at Mach 1.1 (104 to 110), the unstart spill drag coefficient (to the 0.2 g), the SAS gains (to
the YF-12's SAS-on Dutch roll), and the autopilot gains (by flying it: Mach hold 0.1 rad per Mach per second plus
2 rad per Mach, heading hold for a 20 s time constant, roll-rate damping).

The transonic acceleration row is flown on maximum afterburner: on minimum afterburner (the manual's setting
below Mach 0.9) the model cannot accelerate at 140 000 lb and 25 000 ft (21 400 lbf of thrust against 22 800 lbf
of drag at Mach 0.75). The model's own static margin by Mach at a 25 % c.g.: -3.0 % (0.6), 1.2 % (0.9),
7.7 % (1.2), 7.6 % (1.5), 4.8 % (2.0), 3.8 % (2.5), 2.9 % (3.0), 2.1 % (3.2). The share of net thrust from
the inlet, engine and nozzle at Mach 3.2 comes out 33 / 137 / -70 %. That share depends on where the control-volume
boundaries are drawn, so it is reported and not compared.

The gate flies the SR-71 three ways, each replayed natively to the same bits: `smoke.mjs` (a take-off and a
Mach 3.2 cruise with an unstart), `tape/sr71-flight.ts` (130 s at Mach 3 on the Tape SAS and autopilot: a 30
degree turn and a left unstart; heading within 0.9 degrees, Mach 3.004 against 3.000, bank never past 31.2
degrees), and, with `--browser`, `sr71_browser_check.py` (a take-off on the keys in the real page with the SAS
running, then Mach 3 on the autopilot through an unstart).

### Where it would mislead an SR-71 pilot

- **Lateral response to an unstart is about a third of the YF-12's** (roll rate 3.6 against 12 deg/s, yaw rate
  1.2 against 3.5). Spill drag is applied at the nacelle, but the real event also has a large side force and a
  rolling moment from the disturbed flow over the wing; those are not modelled. The violent yaw that crews describe
  will feel tame here.
- **Hot days**: fuel flow rises only 1 % at standard +10 C, where the manual's charts show about 16 %. The cycle
  does not lose enough airflow and thrust with compressor inlet temperature.
- **Low speed aerodynamics are the Mach 0.6 flight derivatives held constant** (TP-2002 has nothing slower), with a
  simple ground effect: take-off, approach and landing are the least trustworthy part of the model.
- **Approach**: 11.7 deg of angle of attack where the manual gives about 10. The aircraft flies about 1.7 deg
  nose-high on final, and lift-off comes about 18 kt later than the manual's figure.
- **Transonic acceleration** takes about 35 % less fuel and time than the manual's chart (flown on maximum afterburner).
  On minimum afterburner it cannot accelerate at all at the heavy weight.
- **c.g. after tanking** moves aft about twice as fast as the manual says per 5 000 lb.
- **CIP after an unstart** stays at about 6 psi where the manual describes a fall toward 4.
- **Dutch roll damping, SAS off**, is lower than the YF-12's (0.008 against 0.06). It is within the tolerance
  stated, but the aircraft is close to neutrally damped in yaw without the SAS.
- **No structural flexibility** (TM-4747 describes the modes), **no aero heating** of the airframe or fuel, **no
  nitrogen, oil, hydraulics, electrics or navigation systems**, no air refuelling, no derichment, no trim drag
  from fuel temperature, no engine start sequence, no TEB, no inlet manual mode beyond the restart switch.
- **Mach hold trades height for Mach.** After a left unstart at Mach 3 it loses about 3 000 ft with a peak descent
  near 6 000 ft/min, and recovers within about a minute. That is how a Mach hold should behave, but it is
  livelier than a real crew would accept.
- **Airborne starts** are pitched and trimmed for level flight by the core at the start power. At power 0.71 and
  100 000 lb the aircraft slowly decelerates at Mach 3, so hands-off it drifts.
- The SAS and autopilot laws are this project's own designs, tuned to published modal data. They are not the
  SR-71's actual SAS or autopilot schedules, which are not public.

### Not verified (from memory, unverified)

- The inlet spike schedule (`spike_aft` in `propulsion.txt`, about 26 inches of travel). From memory of the
  SR-71 inlet literature, with no document or figure to hand. Marked FROM MEMORY UNVERIFIED in the file.
- The wheelbase of 37.8 ft used to place the gear (`core/src/sr71/mod.rs`). From memory, unverified.
- JP-7 lower heating value (43.5 MJ/kg), a typical kerosene value used as an estimate.
- The overall thrust split often quoted for the J58 at Mach 3.2 (inlet 54 %, engine 17 %, ejector 29 %). From
  memory, unverified, so it is not compared.

## The Cessna 172P

`core/src/c172/` models a Cessna 172P (Lycoming O-320-D2J, McCauley fixed-pitch propeller) so that an instructor can
check it against the handbooks, and gives teachers' programs hooks (scenarios, observations, saved states) without
any lesson or grading logic. Every number is cited, CALIBRATED (fitted, listed below), an ESTIMATE or CHOSEN, or marked
FROM MEMORY, UNVERIFIED. The table at the end of this section is printed and asserted by
`core/tests/c172_validation.rs` (and `performance.rs`); a model change that turns a pass into a miss, or a miss into a
pass, fails the test until this table is brought up to date.

### Sources

Obtained (official hosts; kept outside git, read as untrusted data, except the type certificate, which is in
`docs/sources/` with its SHA-256 in `docs/sources/SHA256SUMS`, checked by `check.sh`):

- FAA Type Certificate Data Sheet 3A12 (Textron Aviation, Models 172 thru 172S), Revision 89, 15 September 2026, from
  the FAA Dynamic Regulatory System (document DRSDOCID175852420220260916212847.0001, the only "Current" 3A12; fetched
  2026-11-29 through DRS's anonymous guest session, 338,899 bytes, SHA-256
  `171a9fab6d65b93d47341832030d40ab719af9dd2eb05cc1870e4fbccc7d8141`), section IX, Model 172P: O-320-D2J, 2700 rpm
  (160 hp); propeller McCauley 1C160/DTM 7557, static rpm at maximum permissible throttle "not over 2420, not under
  2300", diameter 74-75 in (p. 14); airspeed limits CAS: Va 99, Vno 127, Vne 158, Vfe 85 kt (p. 14); c.g. range,
  landplane, normal category +39.5 to +47.3 in at 2400 lb, +35.0 to +47.3 at 1950 lb or less; utility +36.5 to +40.5
  at 2100 lb, +35.0 to +40.5 at 1950 lb or less, straight lines between; maximum weight 2400 lb normal, 2100 lb
  utility; seats 2 at +34 to +46, 2 at +73; baggage 120 lb at +95; fuel two 21.5 gal tanks at +48, 40 gal usable;
  control surface movements (p. 15); datum the lower front face of the firewall (p. 16); unusable fuel 18 lb at +46
  (NOTE 1, p. 18); the 172P POH part numbers D1192-13PH, D1212-13PH, D1231-13PH, D1251-13PH (NOTE 4, p. 25).
  `https://drs.faa.gov/api/content/alf/6570f548-f7a0-42dc-8bf5-d7941aee0fed` (needs the cookie that
  `https://drs.faa.gov/guest/login` sets)

- Engine power, derived (not a manufacturer's chart; `core/src/c172/engine.rs`): the rating from TCDS 3A12 above;
  NACA Report 108 (Gage, 1921, "Some Factors of Airplane Engine Performance", NTRS 19930091171): indicated power in
  proportion to the weight of charge, work per unit weight of air independent of speed, the residual gas expanding
  from exhaust to suction pressure as pV^1.3; NACA Report 189 (Sparrow, 1924, "Relation of Fuel-Air Ratio to Engine
  Performance", NTRS 19930091255): maximum power at fuel-air 0.07-0.08, near-minimum fuel consumption at 95 % of
  maximum power, table III (energy per pound of air against mixture); FAA-H-8083-32B, Aviation Maintenance Technician
  Handbook - Powerplant, ch. 1 (mechanical efficiency "approaches 90 percent") and ch. 2 (stoichiometric 0.067, best
  power 0.0725-0.080, best economy 0.060-0.065, burning limits 16:1 and 8:1).
  `https://www.faa.gov/sites/faa.gov/files/03_amtp_ch1.pdf`, `https://www.faa.gov/sites/faa.gov/files/04_amtp_ch2.pdf`.
  Gagg and Farrar's altitude relation, P/P0 = (sigma - 0.117)/0.883 (SAE paper 340096, 1934), is the check on the
  lapse with height; the paper was not obtained, the relation is as commonly quoted.
- Lycoming O-320 Operator's Manual 60297-30, 3rd ed. (publicly downloadable from lycoming.com; copyrighted, so
  numbers only): fig. 3-5 p. 3-13 (the sea-level power curve is drawn full rich: 160 hp at 2700 rpm, specific
  consumption 0.52 lb/(hp h) at full throttle, so 13.7 gal/h; the rating and the breathing are calibrated there),
  fig. 3-9 p. 3-17 (full-throttle power against altitude at 2500-2700 rpm, a validation), fig. 3-10 p. 3-18 (the
  minimum-fuel-flow line, the peak-EGT limit at and below 75 %: 8.7 gal/h at 75 %, 7.0 at 60 %), p. 3-5 (best
  economy at peak EGT), p. 3-7 (oil pressure 115 psi maximum at start), sec. 3 run-up (magneto drop not over 175
  rpm, 50 rpm between). The 8.8 gal/h earlier quoted here is the p. 3-8 operating-conditions table's economy cruise,
  65 % at 2350 rpm, not the minimum-fuel line. Specification: 319.8 cu in, compression 8.5. No chart or table is
  reproduced.
- FAA-H-8083-25C, Pilot's Handbook of Aeronautical Knowledge: manifold pressure, carburettor heat (a power loss "up to
  15 percent") and icing (ch. 7), density altitude examples, ground effect, pitot-static blockages and gyro instruments (ch. 8), VSI lag, and fig. 11-24, the 172P's short-field take-off chart (2,400 lb,
  flaps 10, lift-off 51 KIAS, grass +15 %, -10 % per 9 kt headwind).
  `https://www.faa.gov/regulations_policies/handbooks_manuals/aviation/faa-h-8083-25c.pdf`
- FAA-H-8083-3, Airplane Flying Handbook: flap behaviour (balloon, pitch change), stalls, spins and PARE recovery,
  crosswind landings, engine failures.
  `https://www.faa.gov/sites/faa.gov/files/regulations_policies/handbooks_manuals/aviation/airplane_handbook/00_afh_full.pdf`
- NASA NTRS: 19800016850 and 19820008195 (TP-1636 and TP-1927: a 172 in flight, stalls, spins, modes and inertia), 19730016341
  (TN D-7149: a high-wing single in the full-scale tunnel with power), 19830010962 (Viterna and Corrigan, post-stall), 19930091739 (NACA Report 664, slotted-flap increments),
  19930081293 (Wieselsberger, ground effect), 19930084870 (Smiley and Horne, NACA TN 4110, tyre side force),
  20190000875 (Dryden model verification), 19870012922 (Moorhouse and Heffley, the MIL-F-8785C turbulence and wind
  models as NASA documents them), 19930091715 (NACA Report 640, full-scale propeller C_T, C_P and static thrust:
  the propeller comparison), 19870007382 and 19850016937 (NASA light-airplane spin flight tests).
  19930084610 (NACA TN 1044, Spreiter and Steffen, maximum lift against Mach number: the stalled blade).
- Cessna 172P Pilot's Operating Handbook, pages 1-4 and 5-17 to 5-19 (rate of climb, cruise performance, range), as
  filed in an NTSB accident docket (item 40478291; `docs/sources/`, checksummed): the only handbook pages cited
  directly. Every other handbook figure in the table is still marked recalled.

Not obtained, recalled instead (every use is marked "(recalled)" in the table): the 172P Pilot's Operating Handbook
(no official public host: Textron sells it, the free copies found on the web are unofficial scans; searched again
2026-11-29), MIL-F-8785C itself (the DTIC download was refused; its scales are taken through the NASA reports above), and any
measured C172 spin data. JSBSim's c172p was not used as data.

### What is modelled

- **Atmosphere and altimetry** (`air.rs`, `earth.rs`): the 1976 standard atmosphere referenced to mean sea level
  (EGM geoid), on a non-standard day (`day <hPa> <C offset>`): pressure, temperature and density altitude, a Kollsman
  altimeter (`altimeter` control, 28.10-31.00).
- **Wind and turbulence** (`weather.rs`, `c172/turbulence.rs`): a surface wind with the MIL logarithmic profile below
  1,000 ft and winds aloft; 1-cos gusts to a reported peak; Dryden turbulence (light, moderate, severe or from the wind)
  from a seed, with the angular gradients across the span; each strip sees its own local air. Ground effect by
  Wieselsberger as an effective aspect ratio.
- **Airframe** (`airframe.rs`, `aero.rs`): blade-element strips (wing 6 a side, tailplane, fin) with Helmbold slopes,
  downwash from the wing's lift, the slipstream (momentum theory's jet with a mixing layer at its edge: axial speed on
  the strips it covers, swirl on the fin; the tailplane's share by NACA Report 941), Viterna
  post-stall fitted, with the elevator's full travel and the spin's moments, to NASA CR-3097 and CR-3098; flaps 0-30 at 3 deg/s on the inner 60 % of the span with NACA 664 increments, each side its own drive.
- **Engine and propeller** (`engine.rs`, `propeller.rs`): the O-320 as a derived model (manifold pressure by throttle
  orifice flow, volumetric efficiency, indicated work in proportion to the trapped charge with one constant set by the
  160 hp rating, friction for a mechanical efficiency of 0.90, mixture and EGT laws from FAA-H-8083-32B and NACA
  Report 189; its lapse with height is a prediction, checked against Gagg and Farrar), magnetos, starter, carburettor heat and icing,
  oil temperature and pressure, two tanks and a selector with fuel burned from the stores; a blade-element-momentum
  propeller swept over the disc. Torque reaction, P-factor, spiralling slipstream, slipstream speed and gyroscopic
  precession are separate terms, each in the snapshot.
- **Ground** (`mod.rs` `tyre`, `vehicle.rs` `grip` and `Tyre`): each contact carries an elastic deflection along and
  across its wheel as two integrated stores, so friction holds at rest (parked on a 2 % slope or in a 25 kt crosswind
  the aircraft does not move: `tests/ground.rs`). The tyre's lateral and fore-and-aft springs, relaxation length and
  cornering power come from its size and pressure by NACA TN 4110 (eqs. 23, 33, 48, 64, 83; `docs/sources/`), and the
  side force of a yawed rolling tyre is its eq. 79. Cornering power is 4.7 per radian per unit load at rest (it was an
  estimated 3.0). Tyre size is MIL-T-5041G's 6.00-6; the pressures are from memory. Toe brakes per side, the nosewheel through
  its bungee (10 deg, castering past it), runway surfaces dry, wet and grass. Propeller, wingtip and tail strikes are
  statuses; a wingtip ends the flight only past 0.25 m. A leg's force acts where its wheel stands on the runway
  (`vehicle::standing`: the strut shortens along body z), not at the extended strut's end under the surface, and the
  main wheels are at station 58.2 in, the nose wheel 65 in ahead (the handbook's wheel base; the main wheels' station
  is from owners' weighing records, unverified against the maintenance manual, and agrees with JSBSim's c172p as a
  cross-check). Both were wrong until 6 December 2026 (force at the extended point, wheels at 56.4 and -8.6 in), and
  together they left the weight only 2.5 cm ahead of the main wheels with the tail skid on the ground: an aircraft
  hauled onto its tail at 45 KIAS stayed there, stick back, down to 8 KIAS at idle. It now comes down at 18 KIAS, and
  let go on its tail with the engine stopped it falls back onto its nose wheel at the reference loading and at the
  aft limit (`tests/ground.rs`). The centre of mass is 1.15 m above the runway at rest (ESTIMATE from component
  heights: engine and thrust line 1.24 m by the handbook's propeller clearance, wing and fuel 1.9 m, occupants 1.0 m;
  not changed). The thrust line (`HUB`) is 0.17 m lower than that propeller clearance puts it: an estimate left as
  it was, because every trim in the table was calibrated with it.
- **Weight and balance** (`mass.rs`, `observe.rs`): seats, baggage areas and tanks move the c.g. and inertia; Normal and
  Utility categories and the limits (Vne, Vno, flap speed, load factor, weight, c.g., overspeed) are statuses.
- **Systems and failures** (`systems.rs`): engine, either flap drive (asymmetric flaps), pitot (drain open or blocked),
  static port, alternator (battery and bus), vacuum (gyros run down and drift); a touchdown record.
- **Flight instruments** (`instruments.rs`): the attitude and heading indicators are free gyros held in inertial
  space, so the Earth's rotation and the aircraft's travel move them; the attitude gyro erects toward the apparent
  vertical at 8 deg/min (acceleration and turn errors, minutes to erect after a start), both tumble past their gimbal
  stops. A canted electric turn coordinator with an OFF flag, an inclinometer ball, the regulated vacuum, a
  pendulous magnetic compass reading the WMM2025 field (`wmm.rs`; northerly turning and acceleration errors come from
  the geometry), pitot icing in cloud and the pitot heat that clears it, the alternate static source.
  Validation (`cargo test --release --test c172_instruments -- --nocapture`):

  | Check | Source | Expected | Model |
  |---|---|---|---|
  | Suction at 2,300 rpm | PHAK p. 8-16 | 4.5 to 5.5 in. Hg | 5.00 (idle 3.18) |
  | Vacuum failed, 5 min | PHAK p. 8-16 | rotor < 25 %, attitude off > 10 deg | 19 %, 58 deg off |
  | Attitude indicator erects after a cold start | IFH p. 5-19 | within 5 min (2 to 3 typical) | 2.6 min from 14 deg |
  | Attitude after 60 s at 0.15 g forward | IFH p. 5-19 | nose-up, toward 8.5 deg | 7.9 deg nose-up |
  | Heading indicator drift in an hour, parked at HPN | IFH p. 5-20 (up to 15 deg/h); 15.04 sin(lat) | -6.88 deg/h (Earth -9.88, own +3.0) | -6.88 deg/h |
  | Heading indicator at 70 deg bank | PHAK p. 8-22 (tumbles past ~55 deg) | card spins | 149 deg off in 2 s |
  | Compass turning through N and S, standard rate, HPN | IFH pp. 5-13, 5-14 | lag N, lead S by atan(tan dip sin bank) = 30 deg (rule of thumb: the latitude, 41) | N -24, S +38; half difference 30.9 |
  | Compass heading east, 0.15 g | IFH p. 5-14 (ANDS) | accelerate north, decelerate south | 105 steady, 85 faster, 121 slower |
  | Turn coordinator, standard rate at 100 KTAS | IFH p. 5-21 | 1.00, ball centred | 1.00, ball 0.000 |
  | Turn coordinator breaker out | PHAK p. 8-21 | OFF flag | flag shows |
  | Pitot in cloud at -5 C, 3 min | PHAK p. 8-6 | unheated blocked; heated clear | ice 1.00 / 0.00 |
  | Alternate static pulled in cruise | IFH pp. 5-2, 5-3 | altimeter higher, airspeed greater, VSI momentary climb | +26 ft, +2.7 kt, VSI +406 to +1028 fpm |
- **Brakes** (`mod.rs`, `systems.rs`): each disc heats by the power its friction takes from the wheel's travel and
  cools toward the air (faster in moving air); organic linings fade from about 250 K above the air (ESTIMATES; no
  172P brake-energy figure is public). `cargo test --release --test c172_brakes -- --nocapture`:

  | Check | Source | Expected | Model |
  |---|---|---|---|
  | Maximum braking from 55 KIAS: discs' heat over kinetic energy | energy conservation | 0.6 to 1.0 | 0.96 (476 of 493 kJ), discs +288/+294 K, 159 m |
  | Three stops back to back | fade | third longer than the first by > 15 % | 159, 237, 278 m; discs +752 K, friction 50 % |
  | Cooling after a stop, 5 min | Newton, 600 s still air | 0.542 of the rise | 0.542 |
- **Avionics and autopilot** (`avionics.rs`): NAV 1 and 2 from the panel's frequencies and OBS, powered through their
  breakers, received within line of sight (VOR) and the AIM 1-1-9 service volumes (localizer, glideslope). A
  two-axis rate-based autopilot (original design): ROL, HDG, NAV, APR with glideslope capture; VS and ALT; servos of
  limited authority and rate, auto-trim, disconnect on power, breaker or turn coordinator.
  `cargo test --release --test c172_avionics -- --nocapture`:

  | Check | Source | Expected | Model |
  |---|---|---|---|
  | CMK VOR at 1,000 ft AGL | AIM 1-1-8 | received inside 43.9 nm, OFF beyond | 40.9 nm TO, 46.9 nm OFF |
  | I-HPN service volume, 8 points | AIM 1-1-9 | LOC 18 nm/10 deg, 10 nm/35 deg; GS 10 nm/8 deg | all 8 as published |
  | 90 deg turn to the bug in ALT | FAA-S-ACS-6C (+-10 deg, +-100 ft) | within 5 deg, 100 ft, standard rate | 0.0 deg, 3 ft, 1.08 standard rates (19 deg bank) |
  | VS +500 ft/min, full throttle | selected | 500 +- 50 | 496 |
  | I-HPN 16 coupled, 15 deg intercept below the glideslope | FAA-S-ACS-8C (3/4 scale) | LOC and GS within 3/4 scale, 6 to 1 nm | captured at 86 s; LOC 0.02, GS 0.13 |
  | Breaker pulled | design | disengaged, servos free, trim stays | as designed |
- **DME, ADF, marker lamps, transponder** (`radios.rs`; stations from FAA NASR, 28-day cycle of 26 November 2026, in
  `nav.rs`): the DME ranges on the DME paired with NAV 1 or NAV 2, or holds its channel; slant range, the closure rate
  as ground speed, time to station; it searches 1.0 s with dashes and holds a lost reading 13 s before searching again
  (Bendix/King KN 63 installation manual, table 1-1: "Search Time 1.0 second nominal", "Memory Time 11 to 15
  seconds"; 3.1: dashes in search). DMEs: CMK 113X, DPK 124X (its antenna 159.3 ft), MYV 45X, and Westchester's
  ILS/DME on 109.70 (34X); Beale's localizers have none. Where NASR's remarks call a DME unusable (CMK's five sectors,
  DPK's beyond 25 nm below 5,000 ft and three more, MYV's 275-295 beyond 28 nm below 6,000 ft), no reply arrives: FAA
  Order 8200.1D calls such a facility "unsafe or unreliable" without saying how a receiver shows it; the unlock is the
  one a receiver can show. The ADF points at FR 407, IS 366 (compass locators, 15 nm), SKU 261 or SW 335 kHz (MH,
  25 nm; AIM TBL 1-1-8), parks at 90 deg on ANT, and holds without a signal. Its errors: the quadrantal error (3 deg at
  the 45 deg points, ESTIMATE: no published size), and, when the world keeps the time (a weather record's `wx time`),
  the night effect: the sky wave's amplitude from ICAO Annex 10 vol. I attachment C 6.3.4's distances (carried in to
  these beacons' ranges: 3 to 5 deg within 25 nm), strongest within an hour of sunset and sunrise (CASA's NDB/ADF
  notes 4.1), a slow deterministic wander. Not modelled: thunderstorms, mountain effect, shoreline refraction (no
  primary source for its size), dip error. NASR lists no marker beacons at either field: the lamps light on TEST.
  The headset: the snapshot's `audio_*` fields name the station each selected source hears and web/sound.js keys its
  Morse ident: VOR and localizer at 1020 Hz three times in a 30 s cycle and the DME's once at 1350 Hz (Annex 10 vol. I
  3.3.6.5, 3.1.3.9; AIM 1-1-7), a beacon continuously at 1020 Hz, a 0.15 s dot (3.1.3.9.4: 0.10 to 0.16 s); the
  marker receiver's TEST plays the outer (400 Hz, two dashes a second), middle (1300 Hz, dot-dash 95 a minute) and
  inner (3000 Hz, six dots a second) patterns in turn (3.1.7.4, 3.1.7.5; FAA Order 8200.1D 15-1.d); no allocation a
  frame; nothing of it touches the flight. Mode C reports the static source's pressure altitude in 100 ft steps centred
  on each hundred (ICAO Annex 10 vol. IV 3.1.1.7.12.2.3 and its code table); IDENT 18 s (3.1.1.7.13: 15 to 30 s;
  Mode S's timer 18 s). Failures `dme`, `transponder`, `encoder`, `adf`. NASR also corrected three localizer
  antennas (HPN 34 by 3 m, BAB 15 by 130 m, BAB 33 by 600 m, whose derived course width is now 2.66 deg), and the
  autopilot's glide path follows the tuned approach's angle (Beale 15's 2.75 deg; it flew 3 deg on every approach).
  `cargo test --release --test c172_radios -- --nocapture`:

  | Check | Source | Expected | Model |
  |---|---|---|---|
  | DME over CMK 1 nm up; 20 nm out at 6,000 ft; 45 nm at 1,000 ft; Beale's ILS | AIM 1-1-7 (slant range; 199 nm at line of sight); NASR | 1.000; 20.024; none; none | 1.000; 20.035 (tangent planes 0.01 nm apart); none; none |
  | DME flown straight at CMK from 25 nm | AIM 1-1-7; KN 63 (search 1.0 s) | searching at 0.5 s; the speed over the ground | within 2 kt; not valid at 0.5 s |
  | DME in and out of CMK's unusable sectors | NASR NAV_RMK | no reply in 180-200, 055-135 beyond 20 nm below 5,000 ft, 000-015 beyond 20 nm | as NASR, six cases |
  | DME memory into CMK's 180-200 sector | KN 63 (memory 11 to 15 s) | held 13 s, then dashes | held to 13.0 s |
  | ADF quadrantal error | ESTIMATE | 0 on the axes, 3 deg at the 45 deg points | as set |
  | ADF night effect, SKU at 24 and 5 nm | Annex 10 vol. I att. C 6.3.4 (extrapolated); CASA 4.1 | none by day; up to 4.5 deg at dusk, less at night and close in | 4.4 at dusk, 2.7 at night, 3.5 at 5 nm |
  | ADF on SKU from 20 nm, noon and after sunset, 13 Dec 2026 | the same; NOAA solar equations | steady at noon; a few degrees after sunset | 0.00; 4.27 |
  | Headset sources from the audio panel | design | NAV 1 and DME on CMK, ADF silent out of range, marker TEST | as expected |
  | DME abeam CMK at 5 nm | AIM 1-1-7 | well under 100 kt | -2.7 kt |
  | ADF on FRIKK from 10 nm north, heading east | NASR; AIM TBL 1-1-8 | 91.7 deg relative | 91.7 deg |
  | Mode C 949, 950, 1,049, 1,050, -49, -51 ft | ICAO Annex 10 vol. IV code table | 900, 1,000, 1,000, 1,100, 0, -100 | as the table |
  | Mode C on a 30.30 day, 2,000 ft above HPN | AIM 4-1-20; 14 CFR 91.217 | 2,100 ft (pressure altitude 2,091; altimeter at QNH 2,439) | 2,100; frozen after the static port blocks in a 300 ft descent |
  | IDENT | ICAO Annex 10 vol. IV 3.1.1.7.13 | on at 17 s, off at 18.5 s | as expected |
- **Failures and checklists** (`systems.rs`, `scenario.rs`, `checklist.rs`): 32 failures (instructor `fail.<name>`,
  scheduled, or `random_failures` drawn from the scenario's seed) and the section 3 style checklists that cure or
  contain them. `cargo test --release --test c172_failures -- --nocapture`:

  | Check | Source | Expected | Model |
  |---|---|---|---|
  | Trim runaway, then the checklist | POH sec. 3 | nose down; stops with the breaker | trim -0.30 in 6 s, -13 deg/s pitch; stops |
  | Static blocked in a descent, then ALT STATIC | PHAK ch. 8; POH sec. 3 | frozen; then a few tens of ft | 266 ft frozen high; +26 ft at 95 KIAS |
  | Unheated pitot in cloud at -13 C, then PITOT HT | PHAK p. 8-6; POH sec. 3 | to zero; back | 0 kt; 87 kt after 1 min |
  | Turn coordinator motor fails under the autopilot | design | disconnect at half rotor speed (83 s) | 83 s, flag shows |
  | Left brake lost, both pedals from 30 kt | design | turns right | -1.5 deg both; +79.9 deg left lost |
  | random_failures 3 within 30 seed 7 | design | replayable, distinct, in the window | flap_motor 89 s, attitude_indicator 1074 s, turn_coordinator 494 s |
- **The outside air temperature** is the environment's static (dry-bulb) temperature (`Atmosphere::Gas::temperature`),
  no longer a^2/(gamma R) from the speed of sound, which is the virtual temperature in moist air (2.7 K warm at a dew
  point of 20.6 C). The gas law and the engine's charge density keep the speed of sound's. With weather, the intake
  air's water is the column's at the aircraft's height, every tick (`Env::moisture`).

### Scenario, observation and forks (the platform hooks)

A **scenario** is text, one directive a line, given before `init` (`core.setScenario(text)`, FFI `sim_scenario`):

```text
day 1013.25 0             sea-level pressure (hPa), temperature offset from standard (C)
wind surface 270 15       the wind at 20 ft: from (deg true), kt
wind 3000 290 25          a wind aloft: ft above the ground, from, kt
gusts 25 7                gusts to a peak (kt) along the surface wind, seed
turbulence 42 moderate    Dryden from a seed: light, moderate, severe or wind
load 340 300 28 0         payload lb: front seats, rear seats, baggage 1, baggage 2
fuel 21.5 21.5            US gal a tank (21.5 full, 1.5 unusable)
engine stopped            start with the engine stopped
carb_icing                carburettor icing conditions
runway grass              dry (default), wet or grass
fail engine above 400     engine, flap_left, flap_right, pitot, pitot_and_drain, static, alternator, vacuum;
fail vacuum at 120          from the start, `at` seconds, or `above` ft above the ground (8 at most)
```

Logs are **format 4** (reads 2, 3 and 4): thirteen controls a row and the scenario as `scenario <directive>` lines,
so a replay flies the same weather, loading and failures. Older logs replay unchanged.

The **snapshot** is **schema 7**; hosts read fields by name from `sim_schema`. Beside the true values (`true_airspeed`,
`altitude`, `pitch`...) it carries what the instruments show (`indicated_airspeed` through the 172P's airspeed
calibration and any blockage, `static_indicated`, `altimeter_altitude`, `vsi` with its lag, `attitude_pitch`,
`attitude_roll`, `heading_indicator`), `calibrated_airspeed`, `alpha`, `beta`, `load_factor`, the ball
(`specific_force_*`), `stall_warning`, `buffet`, flaps, engine (`engine_rpm`, `manifold_pressure`, `fuel_flow`, `egt`,
`oil_*`, `carb_ice`), fuel by tank and gauge, electrics, `cg_station`, `category`, the bit sets `c172_limits`,
`failed_systems`, `strikes` (named in the schema), `ground_track`, `height_above_runway`, `runway_along`,
`runway_across` (against the spawn anchor: the threshold and runway heading) and the last touchdown (`touchdown_*`:
time, sink rate, ground speed, drift, crab, distance past the threshold, off the centreline, pitch, bank, first wheel).

**Saved states and forks**: `Session::save`/`restore` (FFI `sim_state_save` into an outbox read with
`sim_outbox_ptr`/`sim_outbox_len`; `sim_state_load` from the inbox; host `saveState()` and `loadState(blob)`). The blob
(`core/src/fork.rs`, format 3, which added the tyres' deflections: 824 to 1,112 bytes for the Cessna, 464 for the SR-71) is every field of the state as
bits, with the held controls. Its head names the vehicle, the tick rate, the scenario, the anchor, the core build the
host gave (`sim_build`: the page's FNV-1a of `sim.wasm`, the same value a log's `core` line carries) and the terrain
(`Terrain::identity`: the tiles' fingerprints and the level heights). It loads into a session initialised with the
same vehicle, scenario, place and tick rate over the same terrain on the same build, each of them checked, and the
restored session flies on bit for bit: `tests/fork.rs` (both vehicles, and every refusal), `tests/record.rs` and the
gate's circuit flight fork part-way and reach the same fingerprint. A fork's own log is its parent's rows plus its own.
A state URL is this blob in the fragment (`web/state-url.js`, `docs/deeplinks.md`).

### Flying it in the page

Keys (one table, `web/keys.js`, read by the page's key handler and by the key help that `?` or F1 opens): the arrows
are a virtual yoke (`web/pilot.js`: a tap is a small input, the throw falls with dynamic pressure above rotation speed,
it centres when let go; down is pull), W/S throttle, A/D rudder, `[` `]` trim (a tap is a step of 0.005, held it runs
at 0.12 per second), B both brakes, comma and full stop left and right toe brake, Shift+B the parking brake, G/Y flaps
down/up a notch, H carburettor heat, Z/X mixture richer/leaner (held), N magnetos (both, left, right, off), hold E to
crank the starter, U fuel selector (both, left, right, off); the nav radio on V (mode), backquote (station) and `;` `'`
(OBS, Shift for ten degrees), J direct-to. Backslash switches the auto-rudder (on by default for a pilot with no rudder
axis: it holds the runway's centreline on the ground and the ball in the air, and is input like any other, so a flight
replays without it); Backspace gives the mouse to the yoke (pointer lock; a click centres it). Controllers are read
through per-device bindings (`web/gamepad.js`), changed in the menu and kept on the device, as the auto-rudder and
mouse-yoke choices are; none of them is in a link. A small indicator shows the yoke, rudder and trim as flown. Keys
are flown in the flight's own time, not the display's (`web/keytime.js`): each key event keeps the time it happened
and is applied at the tick it belongs to, and the yoke, the auto-rudder and the levers are stepped once per tick, so
a key held for 0.2 s is 24 ticks of input at 10 frames per second as at 120, a tap between two slow frames is still
one tick, and the log has every tick's controls. No key stays down when the window loses the keyboard (blur, a
hidden tab, a Command chord on macOS); a script that presses keys must send them again after that, as a keyboard's
auto-repeat does (`sim.held()` says what the flight has down). The
page's controls are flown under node, with no browser, in `test/flight-page.test.mjs` and `test/flight-page-input.test.mjs`. Touch: the row above the buttons (Flap up, Flap down, Heat,
Mix, Mags, Fuel); the menu repeats them with idle cut-off and a two-second start, and holds the scenario presets (calm,
10 kt crosswind, gusty 15G25 with turbulence, hot and high, engine failure after take-off at 400 ft). The tachometer is
the core's engine speed (the old JavaScript estimate is gone); the status lines show RPM, manifold pressure, flaps,
fuel gauges, EGT, oil, volts and amps, limits, strikes and the touchdown; STALL is the core's stall-warning horn.

### Systems (branch `systems`, in progress)

The aircraft's systems are modules beside the flight model, each advanced once a tick after the integration from
the tick's result, and each a few words of the discrete state (saved state format 4). What a host reads and sets is
in [docs/systems-state.md](docs/systems-state.md).

* `c172/powerplant.rs`: the engine's slow state. A lumped cylinder-head heat balance and the oil's, cooled by
  (rho V)^0.6 where V includes the propeller's slipstream; oil quantity, a leak and pressure; liquid fuel on the
  intake's walls (the primer's strokes, a cold engine's unvaporised fuel, a flooded engine), vaporised as the walls
  warm; plug fouling from rich idling; detonation and damage; the carburettor's coldest surface from the fuel's
  evaporation and the expansion past the plate, and ice grown from the air's moisture above saturation there.
* `c172/electrical.rs`: the 28 V system as a circuit solved each tick. The battery (open-circuit voltage by charge,
  internal resistance rising in the cold, polarisation), the alternator a current source limited by its speed and
  regulated to 28.5 V, the over-voltage relay, the main and avionics buses, every load behind its breaker and switch,
  the starter a DC motor on the battery, breakers that trip on heat.
* `c172/fuel.rs`: each tank's outlet uncovered by sideways force (a slip) or closed by a blocked vent; water settled
  in the sumps drawn into the strainer and past it as a slug that stops the engine; the drains; gauges that lag.
* `c172/panel.rs`: 59 cockpit items with their ranges and tooltips, set between ticks and logged.

ESTIMATES (no 172P figure in hand): the battery's 12.75 A h, its resistance (0.025 ohm) and polarisation (0.1 ohm,
20 s); the alternator's 60 A, pulley 3.2, cut-in and full-output speeds; every load's current; the breakers'
ratings; the primer's 1.8 g stroke; the head and oil cooling coefficients; the knock threshold; the sump and strainer
capacities.

**What moved the motion.** `core/tests/systems_baseline.rs` hashes the rigid body and stores (not the discrete
state) through six flights against main 806b850. A take-off, scheduled failures in cruise, a weather flight in dry
air and the 300-second bench flights (`core/tests/gradients.rs`) are main's to the bit. Three move, by design: the
weather flight with `carb_icing` (the ice now grows from the moisture, not at a fixed rate), the engine start (the
starter is fed by the battery, whose voltage sags under the starter's current, and a cold engine's fuel wets its intake), and idling
with the flaps running (at idle the alternator gives less than the loads; the bus falls to the battery's voltage and
the flap motor runs slower). Then every flight moved, by decision (a new core is released with fd-frontier's
aerodynamics): the engine was re-anchored to Lycoming's full-rich rating (60297-30 fig. 3-5 p. 3-13: 160 hp and
13.7 gal/h are full-rich figures, not best power), its air flow took the sqrt(T) volumetric term so the fuel per
horsepower does not depend on the temperature (as the handbook's cruise table has it), and the full-rich mixture
(1.36, was a CHOSEN 1.45) was fitted to that table. Bench bodies 030224c5fa112d10 / 8e034ed8ab7dc0d7 (full
fingerprints fcd9e427a0e6e894 / 60ff16a9b36eb28f).

### Calibrations

| Value | Fitted to |
|---|---|
| Breathing efficiency 0.8198 | 13.7 gal/h at 160 hp, 2700 rpm, full throttle, full rich, sea level (Lycoming 60297-30 fig. 3-5 p. 3-13: 0.52 lb/(hp h)) |
| Full-rich equivalence ratio 1.36 (was 1.45, CHOSEN) | the mean of the 172P handbook's cruise fuel flows (fig. 5-8 p. 5-18, the 83 of 92 cells the engine can make), leaned 50 F rich of peak EGT |
| Carburettor: evaporative drop 46 K at phi 1.3, warmth onset 255.4 K over 55 K, plate 12 K below the bulk air, 30 % of the condensate's latent heat kept, 0.3 g/kg condensate threshold | FAA SAIB CE-09-35 icing chart, glide line: 3.0 F rms over 14 dew points |
| Head cooling 23.6, oil cooling 12.5 (W/K per (kg/(m^2 s))^0.6) | CHT 380 F and oil 190 F at 75 % cruise, 8,000 ft, phi 1.10 (ESTIMATES of O-320 practice) |
| Wing section cl_max 2.00 and stall sharpness 30 | least speeds held at idle: 47.5 KCAS at 950 kg (NASA TP-1636 fig. 23(b)) and the handbook's fig. 5-3, 51 KCAS |
| Share of the jet's rise that the wing's lift feels, 0.28 | maximum lift with power, NASA TN D-7149 fig. 45 |
| Stalled sideslip's roll 0.10 | NASA CR-3097 figs. A8 less A2 |
| Stall-warning ratio 0.75 of the stall angle | 5-10 kt warning, flaps up (recalled) |
| Rudder tab and aileron rig | zero controls at 2450 rpm, 106 KIAS, sea level |
| Engine power constant a0 = 11.64 (gross IMEP over manifold pressure) | 160 hp at 2700 rpm, full throttle, sea level (TCDS 3A12) |
| Friction scale 0.6206 | mechanical efficiency 0.90 at rated power (FAA-H-8083-32B ch. 1) |
| Throttle bore 1.29e-3 m^2 (ESTIMATE: a 40.5 mm effective bore), idle leak 0.24e-4 m^2 | idle 623 rpm |
| Single-magneto factor 0.91 | a magneto drop inside the 125 rpm limit (POH p. 4-13, NTSB docket item 7890077) and Lycoming's 175 rpm, 50 rpm between magnetos (60297-30 sec. 3); the 75 rpm target inside them is CHOSEN |
| Propeller pitch datum -3.0 deg on Ho's chord line | the power the propeller absorbs at the thirty points of the 172P handbook's cruise table (fig. 5-8, NTSB docket item 40478291): +0.2 % mean, 2.9 % rms; each half degree moves it 8 %. The chord and twist are Ho's measurements, not fitted |
| Stalled blade section: c_l max 1.3 at Mach 0.35, held 0.40 rad past the stall | thrust of NACA TR 640's two-blade Clark Y propeller where its blades are stalled (15, 20, 25 deg), within 0.008 in C_T. Its fall with Mach number (1.6 per unit Mach) is NACA TN 1044 fig. 4, not fitted |
| Stalled blade's lost leading-edge suction 0.6 | static 2,336 rpm (TCDS 3A12: 2300-2420). TR 640's stalled power alone would put it near 1.0; at 0.6 the model is 9 % under TR 640's power in the stalled range |
| Fuselage drag area 0.37 | the handbook's cruise at 66 % power, 8,000 ft: 112 KTAS (model 112.1, at 2,486 rpm against the handbook's 2,500) |
| Dry braking friction 0.46 | the landing roll (573 ft flown against 520 recalled from POH fig. 5-10; the 1981 Information Manual p. ii prints 540 ft) |
| Grass rolling resistance 0.064 | PHAK +15 % ground roll on dry grass |

### From memory, unverified

The 172P handbook figures in the table marked "(recalled)" (28 rows of the gate's table on 12 December 2026, down
from 53: three more NTSB dockets gave the 1981 Information Manual pp. ii, 4-20, 4-21 and POH pp. 3-4, 3-16, 3-17,
4-13, now in docs/sources; the rest are listed, with what is still to find, at gradsim.com/validation under "Recalled
only"); the propeller's pitch (57 in; its diameter, 74-75 in, and
the c.g. envelope, weights and stations are now from TCDS 3A12); the flap motor's rate; the nosewheel's 10 deg steering;
the stall-warning reed's place on the left wing; the battery (24 V, 12.75 A h); the 0.7 share of a control deflection
in the separation angle (DATCOM plain-flap ratio); the propeller's ground clearance (11 in); gyro run-down time.

### Not modelled

Icing on the airframe; radios and navigation; the primer and engine fire; tyre wear, hydroplaning and brake fade;
the wing's structural flexing; prop wash on the ground of other aircraft; any aircraft-to-aircraft traffic. The
magnetic compass (northerly turning error and the acceleration error), the turn coordinator's rate gyro, the
directional gyro's earth-rate drift and the horizon's pendulous erection are computed by the panel
(`web/instruments.js`), not integrated in this kernel.

### Known defects and their causes

Each discrepancy below is in the validation table; the numbers come from `core/tests/c172_power.rs` (power
accounting, drag polar, propeller coefficients, elevator authority) and the flown tests.

1. **Short-field take-off, sea level: resolved.** The roll is 761 ft against the chart's 892 and the distance over
   50 ft is 1,706 against 1,628 (both within 15 %). The cause was the propeller. The old model was a constant-pitch
   helix of the "7557" designation's 57 in with the chord inflated 1.82 times to hold the static rpm, and its thrust
   stayed near 500 lbf through the 40-55 kt where the roll is decided: C_T ran 25-38 % above NACA Report 640's
   two-blade Clark Y propeller (fig. 8) at advance ratio 0.4-0.6. The blade is now the McCauley 1C160/DTM7557 as Ho
   measured it (ERAU master's thesis, 2000, table 7: chord and chord-line angle at ten stations), with the section's
   stalled blade modelled on measurement: run on the geometry of TR 640's propeller the blade-element code gives its
   thrust and power within 0.002 and 8 % where the blades are attached with nothing fitted, and the stalled section
   (lift held at 1.3 past the stall, falling with Mach number by NACA TN 1044) is fitted to its thrust where they are
   stalled (`tests/propeller.rs`). Static thrust is 526 lbf at 2,360 rpm against the 465 lbf Chen measured on a 172
   (the old model at the same pitch gave about 700), and the static rpm is 2,336 (TCDS band 2300-2420). Rolling resistance, flap profile drag
   and ground effect were each too small to account for the missing 700 N, and a thrust cut that keeps the thrust-torque
   ratio does not survive: the engine speeds up and the thrust returns. The test also holds the runway heading. The
   measured blade's torque walked the nose off the centreline and the along-track distance then under-read the roll.
   Still short, and still declared misses: the 5,000 ft / 30 C roll (1,376 ft against 1,620) and its distance over
   50 ft (2,563 against 3,160): the engine's power falls too fast with height (item 7). And a 9 kt headwind cuts the
   roll by 19 % rather than the chart note's flat 10 %:
   the note is an allowance, and with the thrust that finally matches the calm roll the acceleration is slow enough
   that the headwind is a larger share of the groundspeed.
2. **Maximum level speed and cruise: resolved** (124 KTAS against 123). The handbook's cruise table (fig. 5-8, in
   NTSB docket item 40478291) gives rpm, power and speed together at thirty points, which separates the propeller
   from the airframe: the power the propeller absorbs at each rpm and speed sets its pitch datum (-3.0 deg on Ho's
   chord line: +0.2 % mean, 2.9 % rms over the thirty), and the speed at a power sets the fuselage drag (66 % at
   8,000 ft: 112.0 KTAS at 2,484 rpm against 112 at 2,500). The old -1 deg datum absorbed 17 % too much power, which
   held the rpm and the power down in the climb. The handbook's 77 % at 8,000 ft is out of the engine model's
   reach (115.7 bhp at full throttle there: item 7).
3. **The spin: steep, as NASA's own 172 flew it.** At full power the sixth turn is at 25 degrees angle of attack and about
   200 deg/s (NASA TP-1927, 128 spins of a 172: about 20 degrees, 200 deg/s), and recovery takes 0.6 of a turn and 1.1 s (half a
   turn, 1 s). At idle it does not spin, as theirs did not. The stalled wing, tail and elevator are fitted to rotary-balance
   tests of a 1/6.5-scale model (NASA CR-3097 and CR-3098; `core/tests/model_b.rs`), none of it to the spins. Left: the
   angle of attack is a few degrees high.
4. **Stall characteristics, what is left** (`docs/c172-pilot-physics.md`, `core/tests/flight_172.rs`). Held with the elevator
   up, the airplane now rolls off slowly and wallows as NASA's did; it used to roll inverted. Still wrong: at full power it
   reaches 59 and 78 degrees of bank where NASA's reached 38 and 40; drag at the stall is 0.1 high; the warning horn
   sounds about 12 kt early with flaps 30 (the reed's strip is flapped and the warning is a fixed fraction of its stall
   angle); a skidded stall does not drop the wing past 15 deg.
5. **The glide and the stopped propeller: resolved.** Engine out at 65 KIAS the glide is 9.6:1 (the recalled 9:1,
   within 1) and a stopped propeller glides farther than a windmilling one (9.9 against 9.6), as the AFH has it.
   Neither was fitted: the fuselage drag is now set by the handbook's cruise speed and the stalled blade by NACA
   TR 640 and the static rpm. With the engine idling (not dead) the best glide is 10.4:1, outside the 9:1 band,
   and `performance.rs` declares that a miss rather than widening the band.
6. **Carburettor heat drop 21 rpm** at the run-up (criterion: more than 20, CHOSEN; it was 19 before the engine was
   derived): heat enters the power law only through the sqrt(T0/T) temperature correction, so the row passes by
   1 rpm. PHAK ch. 7 gives "up to 15 percent" of power for carburettor heat; not asserted.
7. **Climb at 12,000 ft 113 against 145 ft/min.** The climb rows cite the handbook itself (fig. 5-7, p. 5-17, in
   NTSB docket item 40478291) at a 15 % tolerance: 691, 530 and 314 ft/min against 677.5, 515 and 330 at 500, 4,000
   and 8,000 ft pass. The propeller is not the cause: its pitch datum is set by the handbook's cruise table and the
   rpm at Vy is right. Nor, now, is the engine's lapse: against Lycoming's own altitude chart (60297-30 fig. 3-9
   p. 3-17, 24 points at 2500-2700 rpm, sea level to 14,000 ft) the full-throttle power is 0.25 % high on average
   and 1.8 % off at worst. The same engine cannot make 9 of the 92 power settings of the handbook's cruise table
   (8,000 ft 2650 rpm, 10,000 ft 2600, 12,000 ft 2550, each the altitude's highest rpm, and 12,000 ft 2500 at
   ISA+20; `CRUISE ... not reachable` lines of `core/tests/c172_engine.rs`): the handbook asks more of the engine at height
   than Lycoming's chart gives. What remains is between the two published sources (or
   the handbook's airframe at those weights and speeds), not a term of the model.
8. **Tail strikes on a held pull at rotation** (found from the owner's flight): the tail touches past 12.9 deg
   pitch on the mains (15.5 deg just after lift-off). A normal rotation to 8-9 deg never reaches it; half stick or
   more held from 50 KIAS through lift-off does, within 0.7 s (peak pitch rate 40-54 deg/s at full aft stick, a
   10.2 kN m nose-up moment of which half is the propeller slipstream on the tailplane at full power). Those
   figures are from before 12 December 2026, when the slipstream was applied at its full far-wake speed where the
   tube covered the tailplane. Since then the jet's edge is a mixing layer (Brown and Roshko 1974, eq. 5.3) and the
   tailplane keeps 0.68 of the jet's rise in dynamic pressure, fitted to NACA Report 941's eq. 5 (the unfitted model
   gave 1.4 to 1.6 times the report's gain in tail effectiveness with power). With full throttle and the stick held
   full aft from rest the nose wheel now leaves the runway at 7.0 kt over the ground at 2,400 lb and 44.6 in (was
   3.5), 14.9 kt with two aboard (was 8.0) and 2.3 kt at the aft limit (was 1.6); held there, the tail still drags
   from about 11 kt and the aircraft leaves the ground stalled near 48 kt and drops a wing. No handbook gives the
   speed at which a 172's nose wheel comes up; what is left in the model's favour of an early one is unverified: the
   thrust line 0.09 m below the centre of mass, the main wheels' station, and 4.6 deg of pitch from the nose strut's
   extension. Eased off as the nose wheel lifts (the handbook's soft-field take-off) it flies away at 44 to 48 KIAS
   with the tail clear (`tests/ground.rs`). Carrying the tube down with the wing's downwash (a trial) moved the
   strike attitude by under 1 deg. The
   page's touch stick reaches full elevator with a 70 pt drag, so an ordinary-looking pull is a large input. Strikes
   are now events with a time (`strike_time`, `strike_parts`) and the page shows one for 10 s.
9. **Calibrations that stand in for predictions**: the propeller's section lift ceiling and its one degree of pitch
   bias (the blade's chord and twist are now Ho's measurements of the 1C160/DTM7557, not a chord scaled to the
   static rpm), the wing section's cl_max (to the recalled stall speed), the stall-warning ratio, the rigging, the
   dry braking friction (to the landing roll) and the grass rolling resistance.
   The engine has one power constant, set by the type certificate's rating; its behaviour with height and
   throttle is a prediction (Gagg and Farrar row).
10. Recalled figures: the POH is still not reachable from an official public host, so its figures stand, marked
   "(recalled)". The FAA TCDS 3A12 (Rev. 89) was obtained on 2026-11-29: it confirms the recalled static rpm range,
   propeller, weights, stations and fuel, and corrected the c.g. envelope's forward limits (normal +39.5 in at 2400
   lb, was recalled as +38.5; utility +36.5 at 2100 lb, was +37.5). It also gives control surface travels the model
   does not use as such (elevator up 28 / down 23 deg, ailerons up 20 / down 15, rudder 16 each way; the strips'
   `travel` is 25, 17 and 17 deg, each with its own effectiveness factor), and its airspeed limits are CAS where the
   limit statuses compare KIAS: both noted, not changed.

### Validation table

Generated from the gate's run (`web/validation/validation.json`, core build a21aadbe); gradsim.com/validation
has the same rows with their source documents, test links, history, and flights you can fly again. Regenerate
this table from that file after a run that changes a figure.

| Item | Published | Modelled | Tolerance | Outcome | Source; test |
|---|---|---|---|---|---|
| Tailplane effectiveness with power over without, T_c 0.1 | 1.098 | 1.100 | 0.1 | CALIBRATION | NACA Report 941 eq. 5, fig. 10; `aero.rs:177` |
| Tailplane effectiveness with power over without, T_c 0.2 | 1.195 | 1.195 | 0.1 | CALIBRATION | NACA Report 941 eq. 5, fig. 10; `aero.rs:177` |
| Tailplane effectiveness with power over without, T_c 0.4 | 1.391 | 1.378 | 0.1 | CALIBRATION | NACA Report 941 eq. 5, fig. 10; `aero.rs:177` |
| Tailplane effectiveness with power over without, T_c 0.7 | 1.684 | 1.640 | 0.1 | CALIBRATION | NACA Report 941 eq. 5, fig. 10; `aero.rs:177` |
| Tailplane effectiveness with power over without, T_c 1.0 | 1.977 | 1.893 | 0.1 | CALIBRATION | NACA Report 941 eq. 5, fig. 10; `aero.rs:177` |
| Cruise at 66 % power (105.6 bhp), 8,000 ft standard (KTAS; fuselage drag fitted) | 112.00 kt | 111.73 kt | 1.5 % | CALIBRATION | C172P POH fig. 5-8, p. 5-18 (NTSB docket item 40478291); `c172_power.rs:307` |
| The same cruise: rpm | 2500.00 rpm | 2482.10 rpm | 2 % | PASS | C172P POH fig. 5-8, p. 5-18 (NTSB docket item 40478291); `c172_power.rs:309` |
| Pro-spin controls give a developed spin (mean alpha above 20 deg over the last turn) | 1.00 | 1.00 | 0 | PASS | AFH ch. 5 (spin phases); POH sec. 4: spins approved, Utility category (recalled); `c172_validation.rs:1134` |
| Turn rate in the last held turn | 200.00 deg/s | 208.73 deg/s | 40 deg/s | PASS | NASA TP-1927 (NTRS 19820008195), a 172's spins at full power; `c172_validation.rs:1144` |
| PARE recovery stops the rotation within one turn | 1.00 | 1.00 | 0 | PASS | AFH ch. 5; POH sec. 4 spin recovery (recalled); `c172_validation.rs:1154` |
| Height lost from the entry, through a 20 s hold, to level flight | 2500.00 ft | 2807.76 ft | 1200 ft | PASS | the 20 s hold in this test; the POH does not publish a height for that long a spin; `c172_validation.rs:1164` |
| Altimeter at 29.92, standard day, parked on HPN 16, less the c.g. height | 439.00 ft | 438.51 ft | 3 ft | PASS | FAA NASR (HPN 16 threshold elevation); `c172_validation.rs:86` |
| Altimeter set to QNH 30.30 on a 30.30 day | 439.00 ft | 438.51 ft | 3 ft | PASS | FAA NASR; definition of QNH; `c172_validation.rs:101` |
| Same day, altimeter left at 29.92: reads low by | -347.00 ft | -348.99 ft | 10 ft | PASS | PHAK FAA-H-8083-25C ch. 8 (about 1 in. Hg per 1,000 ft); 29.92-30.30 by the standard relation; `c172_validation.rs:103` |
| Density altitude, 5,048 ft pressure altitude at 30 C | 7855.00 ft | 7857.34 ft | 2 % | PASS | PHAK ch. 8; `c172_validation.rs:122` |
| Density altitude, 5,048 ft pressure altitude at -25 C | 1232.00 ft | 1230.79 ft | 5 % | PASS | PHAK ch. 8; `c172_validation.rs:123` |
| Density altitude, 5,718 ft pressure altitude at 70 F (chart reading) | 7700.00 ft | 7707.55 ft | 3 % | PASS | PHAK fig. 11-22, sample problem 1; `c172_validation.rs:133` |
| Core density altitude, HPN at ISA+25 (against the same relation) | 3222.17 ft | 3222.18 ft | 1 ft | PASS | consistency; `c172_validation.rs:147` |
| Rated power, 2700 rpm, full throttle, best-power mixture, sea level static | 160.00 hp | 159.99 hp | 0.5 hp | CALIBRATION | TCDS 3A12 Rev. 89 p. 14: O-320-D2J, 2700 rpm (160 hp); `c172_validation.rs:561` |
| Mechanical efficiency at rated power (brake over indicated) | 0.90 | 0.90 | 0.005 | CALIBRATION | FAA-H-8083-32B ch. 1: approaches 90 percent (sets the friction scale); `c172_validation.rs:586` |
| Full-throttle power lapse, 2700 rpm, 4,000 to 12,000 ft standard, worst of 3, of sea-level power | 0.00 % | -2.37 % | 4 % | PASS | Gagg and Farrar, SAE 340096 (1934): (sigma - 0.117) / 0.883; `c172_validation.rs:620` |
| Full-throttle manifold pressure, 2700 rpm, sea level static | 28.92 in. Hg | 28.94 in. Hg | 0.4 in. Hg | CALIBRATION | PHAK ch. 7 (below ambient when running); a loss of about 1 in. Hg (ESTIMATE, throttle bore); `c172_validation.rs:631` |
| Fuel flow at 100 % power, best-power mixture | 13.70 gal/h | 13.73 gal/h | 0.2 gal/h | CALIBRATION | Lycoming 60297-30 fig. 3-10; `c172_validation.rs:626` |
| Minimum fuel flow at 75 % power, 2500 rpm | 8.80 gal/h | 8.54 gal/h | 10 % | PASS | Lycoming 60297-30 fig. 3-10; `c172_validation.rs:642` |
| Minimum fuel flow at 60 % power, 2500 rpm | 7.00 gal/h | 7.24 gal/h | 10 % | PASS | Lycoming 60297-30 fig. 3-10; `c172_validation.rs:642` |
| Lift increase on lowering 10 deg of flap (the balloon), CL | 0.25 | 0.18 | 0.25 | PASS | AFH ch. 9: initial flap balloons (sign; magnitude not published); `c172_validation.rs:453` |
| Pitch attitude rises when 30 deg of flap runs out, controls held | 1.00 | 1.00 | 0 | PASS | AFH ch. 9 (balloon, pitch up); `c172_validation.rs:490` |
| The aircraft climbs (balloons) as the flaps run out | 1.00 | 1.00 | 0 | PASS | AFH ch. 9; `c172_validation.rs:500` |
| Induced drag reduction, wing at h = b x 1 | 1.40 % | 0.00 % | 1.5 % | PASS | PHAK FAA-H-8083-25C ch. 5 (ground effect); `c172_validation.rs:192` |
| Induced drag reduction, wing at h = b x 0.25 | 23.50 % | 23.10 % | 2 % | PASS | PHAK FAA-H-8083-25C ch. 5 (ground effect); `c172_validation.rs:192` |
| Induced drag reduction, wing at h = b x 0.1 | 47.60 % | 48.49 % | 2 % | PASS | PHAK FAA-H-8083-25C ch. 5 (ground effect); `c172_validation.rs:192` |
| Airframe induced-drag reduction at CL 0.8, wing at b x 0.25 | 23.50 % | 22.69 % | 6 % | PASS | PHAK ch. 5; tail and fuselage included; `c172_validation.rs:237` |
| Airframe induced-drag reduction at CL 0.8, wing at b x 0.1 | 47.60 % | 46.72 % | 6 % | PASS | PHAK ch. 5; tail and fuselage included; `c172_validation.rs:237` |
| Landing ground roll, flaps 30, maximum braking, S.L. 15 C | 520.00 ft | 573.23 ft | 15 % | PASS | POH fig. 5-10 (recalled); the Information Manual p. ii prints 540 ft, sea level, standard day (NTSB docket item 40175286); `c172_validation.rs:1322` |
| Wet runway lengthens the landing roll (ratio above 1.2) | 1.00 | 1.00 | 0 | PASS | AFH ch. 9 (wet runways, reduced braking); `c172_validation.rs:1371` |
| Landing, calm: the flight continues (no crash) | 1.00 | 1.00 | 0 | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1335` |
| Landing, calm: no strike | 0.00 | 0.00 | 0 | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1336` |
| Landing, calm: sink rate at touchdown under 400 ft/min | 0.00 ft/min | 95.15 ft/min | 400 ft/min | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1338` |
| Landing, calm: on the centreline within 3 m | 0.00 m | 2.15 m | 3 m | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1348` |
| Landing, calm: crab at touchdown within 3 deg | 0.00 deg | -0.14 deg | 3 deg | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1349` |
| Landing, calm: drift at touchdown within 1 m/s | 0.00 m/s | 0.50 m/s | 1 m/s | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1350` |
| Landing, 15 kt crosswind from the right: the flight continues (no crash) | 1.00 | 1.00 | 0 | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1335` |
| Landing, 15 kt crosswind from the right: no strike | 0.00 | 0.00 | 0 | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1336` |
| Landing, 15 kt crosswind from the right: sink rate at touchdown under 400 ft/min | 0.00 ft/min | 181.37 ft/min | 400 ft/min | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1338` |
| Landing, 15 kt crosswind from the right: on the centreline within 3 m | 0.00 m | 0.85 m | 3 m | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1348` |
| Landing, 15 kt crosswind from the right: crab at touchdown within 3 deg | 0.00 deg | -0.88 deg | 3 deg | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1349` |
| Landing, 15 kt crosswind from the right: drift at touchdown within 1 m/s | 0.00 m/s | 0.38 m/s | 1 m/s | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1350` |
| Wing-low crosswind landing: the upwind main touches first | 1.00 | 1.00 | 0 | PASS | AFH ch. 9 (crosswind landing); 1981 Model 172P Information Manual p. 4-20: direct crosswinds of 15 knots demonstrated (NTSB docket item 40175286); `c172_validation.rs:1353` |
| Static rpm, full throttle, sea level standard | 2360.00 rpm | 2369.24 rpm | 30 rpm | CALIBRATION | TCDS 3A12 Rev. 89 p. 14: 2300-2420; `c172_validation.rs:692` |
| Idle rpm, throttle closed, full rich | 650.00 rpm | 662.58 rpm | 50 rpm | CALIBRATION | POH (recalled, about 600-700); `c172_validation.rs:709` |
| Magneto drop at an 1800 rpm run-up (within the 125 rpm limit) | 75.00 rpm | 69.04 rpm | 50 rpm | CALIBRATION | POH p. 4-13, Magneto Check: drop not to exceed 125 RPM (NTSB docket item 7890077); 75 rpm is a CHOSEN target inside it; `c172_validation.rs:719` |
| Carburettor heat at the run-up: rpm drops | 1.00 | 1.00 | 0 | PASS | PHAK ch. 7 (carburetor heat decreases power); AFH ch. 2; `c172_validation.rs:755` |
| Normal rotation (to 8 deg at 55 KIAS): no tail strike | 0.00 | 0.00 | 0 | PASS | AFH ch. 5 (normal take-off); `c172_validation.rs:2078` |
| Half stick held through lift-off: the tail strikes (event recorded) | 1.00 | 1.00 | 0 | PASS | what the model does; `c172_validation.rs:2088` |
| Engine failure armed at 400 ft: runs below, stops above | 1.00 | 1.00 | 0 | PASS | scenario semantics; `c172_validation.rs:1555` |
| Failed engine at about 65 KIAS: the propeller windmills | 1.00 | 1.00 | 0 | PASS | AFH ch. 17 (engine failure; the propeller windmills); `c172_validation.rs:1565` |
| The failure is reported | 1.00 | 1.00 | 0 | PASS | snapshot failed_systems; `c172_validation.rs:1575` |
| Pitot blocked, drain open: the airspeed reads zero | 0.00 kt | 0.00 kt | 1 kt | PASS | PHAK ch. 8 (blocked pitot-static systems; gyros); `c172_validation.rs:1600` |
| Pitot and drain blocked: the airspeed rises in a climb (acts as an altimeter) | 1.00 | 1.00 | 0 | PASS | PHAK ch. 8 (blocked pitot-static systems; gyros); `c172_validation.rs:1617` |
| Static blocked: the altimeter freezes | 0.00 ft | 0.00 ft | 1 ft | PASS | PHAK ch. 8 (blocked pitot-static systems; gyros); `c172_validation.rs:1638` |
| Static blocked: the VSI reads zero | 0.00 ft/min | 0.00 ft/min | 20 ft/min | PASS | PHAK ch. 8 (blocked pitot-static systems; gyros); `c172_validation.rs:1639` |
| Static blocked: the airspeed reads low in a climb | 1.00 | 1.00 | 0 | PASS | PHAK ch. 8 (blocked pitot-static systems; gyros); `c172_validation.rs:1640` |
| Vacuum failed 5 min ago: the attitude indicator's bank is off by more than 5 deg | 1.00 | 1.00 | 0 | PASS | PHAK ch. 8 (blocked pitot-static systems; gyros); `c172_validation.rs:1662` |
| Alternator failed: the ammeter shows a discharge | 1.00 | 1.00 | 0 | PASS | POH pp. 3-16, 3-17, Electrical Power Supply System Malfunctions: low-voltage light and ammeter discharge (NTSB docket item 40423206); `c172_validation.rs:1681` |
| Left flap jammed, 30 selected: the left stays up, the aircraft rolls left | 1.00 | 1.00 | 0 | PASS | AFH ch. 17 (asymmetric flaps); `c172_validation.rs:1700` |
| Short-field take-off ground roll, S.L. 15 C | 892.50 ft | 888.91 ft | 15 % | PASS | PHAK FAA-H-8083-25C fig. 11-24 (short field, flaps 10, 2,400 lb); `c172_validation.rs:1518` |
| Short-field take-off over 50 ft, S.L. 15 C | 1627.50 ft | 1611.89 ft | 15 % | PASS | PHAK FAA-H-8083-25C fig. 11-24 (short field, flaps 10, 2,400 lb); `c172_validation.rs:1519` |
| Short-field take-off ground roll, 5,000 ft 30 C | 1620.00 ft | 1491.81 ft | 15 % | PASS | PHAK FAA-H-8083-25C fig. 11-24 (short field, flaps 10, 2,400 lb); `c172_validation.rs:1520` |
| Short-field take-off over 50 ft, 5,000 ft 30 C | 3160.00 ft | 2680.75 ft | 15 % | **MISS** | PHAK FAA-H-8083-25C fig. 11-24 (short field, flaps 10, 2,400 lb); `c172_validation.rs:1521` |
| Hot and high over sea level, ground roll ratio | 1.82 | 1.68 | 15 % | PASS | PHAK FAA-H-8083-25C fig. 11-24 (short field, flaps 10, 2,400 lb); `c172_validation.rs:1522` |
| Dry grass over paved, ground roll ratio | 1.15 | 1.17 | 0.02 | CALIBRATION | PHAK fig. 11-24 note 3: +15 %; `c172_validation.rs:1523` |
| 9 kt headwind over calm, ground roll ratio | 0.90 | 0.81 | 0.04 | **MISS** | PHAK fig. 11-24 note 2: -10 % per 9 kt; `c172_validation.rs:1533` |
| Stall, flaps 0, 2400 lb, static CLmax 1.49: KCAS | 51.00 kt | 52.27 kt | 2.5 kt | CALIBRATION | 1981 Model 172P Information Manual p. ii, Performance - Specifications: stall speed (KCAS), power off, flaps up 51 kt, flaps down 46 kt (NTSB docket item 40175286); `c172_validation.rs:400` |
| Stall, flaps 0: indicated, through the airspeed calibration | 44.00 kt | 45.91 kt | 3 kt | CALIBRATION | POH fig. 5-3, 5-1 (recalled); `c172_validation.rs:410` |
| Stall, flaps 10, 2400 lb, static CLmax 1.54: KCAS | 48.00 kt | 51.45 kt | 2.5 kt | **MISS** | POH fig. 5-3 (recalled); `c172_validation.rs:400` |
| Stall, flaps 10: indicated, through the airspeed calibration | 35.00 kt | 44.08 kt | 3 kt | **MISS** | POH fig. 5-3, 5-1 (recalled); `c172_validation.rs:410` |
| Stall, flaps 30, 2400 lb, static CLmax 1.73: KCAS | 46.00 kt | 48.48 kt | 2.5 kt | PASS | 1981 Model 172P Information Manual p. ii, Performance - Specifications: stall speed (KCAS), power off, flaps up 51 kt, flaps down 46 kt (NTSB docket item 40175286); `c172_validation.rs:400` |
| Stall, flaps 30: indicated, through the airspeed calibration | 33.00 kt | 42.12 kt | 3 kt | **MISS** | POH fig. 5-3, 5-1 (recalled); `c172_validation.rs:410` |
| Track minus air-relative course, 20 kt direct crosswind | 9.73 deg | 9.59 deg | 0.5 deg | PASS | wind triangle (asin Vw / TAS); `c172_validation.rs:291` |
| Altimeter reading at 5,000 ft true, ISA+20, set to QNH | 4629.63 ft | 4669.39 ft | 1 % | PASS | 4 % per 10 C rule (ICAO cold-temperature correction, used warm); `c172_validation.rs:168` |
| Rate of climb at Vy, 500 ft standard, 2,400 lb | 677.50 ft/min | 663.34 ft/min | 15 % | PASS | C172P POH fig. 5-7, p. 5-17 (NTSB docket item 40478291); `c172_validation.rs:1906` |
| Rate of climb at Vy, 4000 ft standard, 2,400 lb | 515.00 ft/min | 531.58 ft/min | 15 % | PASS | C172P POH fig. 5-7, p. 5-17 (NTSB docket item 40478291); `c172_validation.rs:1906` |
| Rate of climb at Vy, 8000 ft standard, 2,400 lb | 330.00 ft/min | 359.18 ft/min | 15 % | PASS | C172P POH fig. 5-7, p. 5-17 (NTSB docket item 40478291); `c172_validation.rs:1906` |
| Rate of climb at Vy, 12000 ft standard, 2,400 lb | 145.00 ft/min | 193.63 ft/min | 15 % | **MISS** | C172P POH fig. 5-7, p. 5-17 (NTSB docket item 40478291); `c172_validation.rs:1906` |
| Same throttle: rpm higher at 110 KIAS than at 70 | 1.00 | 1.00 | 0 | PASS | AFH ch. 2 (fixed-pitch propeller); `c172_validation.rs:1926` |
| Full-power climb at Vy: right rudder centres the ball | 1.00 | 1.00 | 0 | PASS | AFH ch. 3 (left-turning tendencies); `c172_validation.rs:1944` |
| Torque reaction rolls left | 1.00 | 1.00 | 0 | PASS | PHAK ch. 5 (torque reaction); `c172_validation.rs:1954` |
| P-factor yaws left at climb angle of attack | 1.00 | 1.00 | 0 | PASS | PHAK ch. 5 (asymmetric loading); `c172_validation.rs:1964` |
| Left tank dry and selected: the engine stops | 0.00 | 0.00 | 0 | PASS | POH sec. 3 (recalled): fuel starvation; `c172_validation.rs:1978` |
| Selector to BOTH: it restarts windmilling at 80 KIAS | 1.00 | 1.00 | 0 | PASS | POH p. 3-4, Engine Failure During Flight: fuel selector BOTH, mixture RICH, ignition BOTH (NTSB docket item 7890077); `c172_validation.rs:1988` |
| Glide ratio at 65 KIAS, propeller windmilling | 9.11 :1 | 9.48 :1 | 1 :1 | PASS | POH p. 3-4: 65 KIAS (NTSB docket item 7890077); the ratio about 9:1 from POH fig. 3-1 (recalled); AFH ch. 17; `c172_validation.rs:2008` |
| A stopped propeller glides farther than a windmilling one | 1.00 | 1.00 | 0 | PASS | AFH ch. 17 (windmilling drag); `c172_validation.rs:2018` |
| Stall warning margin, flaps up | 7.50 kt | 5.88 kt | 2.5 kt | CALIBRATION | POH sec. 7: 5 to 10 kt (recalled); `c172_validation.rs:924` |
| Height lost in the textbook recovery, flaps up | 230.00 ft | 173.27 ft | 150 ft | PASS | POH fig. 5-3 note: up to 230 ft (recalled); `c172_validation.rs:934` |
| Stall warning margin, flaps 30 | 7.50 kt | 9.76 kt | 2.5 kt | PASS | POH sec. 7: 5 to 10 kt (recalled); `c172_validation.rs:924` |
| Forward c.g., idle, wheel on its stop: it mushes, the nose does not break | 0.00 deg | 0.00 deg | 3 deg | PASS | NASA TP-1927 (NTRS 19820008195) p. 12 and fig. 13: no stall at idle at 22.7 % chord; `c172_validation.rs:949` |
| Maximum lift that the jet adds, flaps up, thrust 0.14 q S | 0.0991 | 0.0791 | 0.05 | CALIBRATION | NASA TN D-7149 (NTRS 19730016341) fig. 45, p. 138, less the thrust's own lift; `flight_172.rs:452` |
| Maximum lift that the jet adds, flaps up, thrust 0.3 q S | 0.1323 | 0.1448 | 0.05 | CALIBRATION | NASA TN D-7149 (NTRS 19730016341) fig. 45, p. 138, less the thrust's own lift; `flight_172.rs:452` |
| Directional stability that power adds, 8 deg, thrust 0.3 q S | 0.0000 1/deg | 0.0002 1/deg | 0.0005 1/deg | PASS | NASA TN D-7149 (NTRS 19730016341) figs. 54 and 55, p. 148-149: power did not raise it; `flight_172.rs:472` |
| Right rudder that full power asks for, flaps up, 52 kt | 4.3000 deg | 4.9581 deg | 1 deg | PASS | NASA TP-1636 (NTRS 19800016850) fig. 21(b), p. 67 (150 hp); `flight_172.rs:288` |
| Dutch roll period, 105 kt, controls fixed | 2.7500 s | 2.9553 s | 15 % | PASS | NASA TP-1636 (NTRS 19800016850) table VI, p. 26; `flight_172.rs:406` |
| Dutch roll damping ratio, 105 kt, controls fixed | 0.3450 | 0.2820 | 0.08 | PASS | NASA TP-1636 (NTRS 19800016850) table VI, p. 26; `flight_172.rs:407` |
| Spiral, 105 kt: growth of a bank left alone (nearly neutral: half or double in 20 s or more) | -0.0310 1/s | -0.0209 1/s | 0.04 1/s | PASS | NASA TP-1636 (NTRS 19800016850) fig. 20(a), p. 62; `flight_172.rs:419` |
| Right rudder that full power asks for, flaps up, 74 kt | 3.3000 deg | 3.5369 deg | 1 deg | PASS | NASA TP-1636 (NTRS 19800016850) fig. 21(b), p. 67 (150 hp); `flight_172.rs:288` |
| Dutch roll period, 70 kt, controls fixed | 4.0000 s | 3.9505 s | 15 % | PASS | NASA TP-1636 (NTRS 19800016850) table VI, p. 26; `flight_172.rs:406` |
| Dutch roll damping ratio, 70 kt, controls fixed | 0.3000 | 0.3158 | 0.08 | PASS | NASA TP-1636 (NTRS 19800016850) table VI, p. 26; `flight_172.rs:407` |
| Spiral, 70 kt: growth of a bank left alone (nearly neutral: half or double in 20 s or more) | 0.0380 1/s | 0.0034 1/s | 0.04 1/s | PASS | NASA TP-1636 (NTRS 19800016850) fig. 20(c), p. 64; `flight_172.rs:419` |
| Right rudder that full power asks for, flaps up, 90 kt | 1.9000 deg | 2.6690 deg | 1 deg | PASS | NASA TP-1636 (NTRS 19800016850) fig. 21(b), p. 67 (150 hp); `flight_172.rs:288` |
| Sideslip at 99 kt: bank per degree | 1.3500 deg/deg | 1.2679 deg/deg | 25 % | PASS | NASA TP-1636 (NTRS 19800016850) fig. 18(a), p. 53; `flight_172.rs:381` |
| Sideslip at 99 kt: aileron per degree, both sides together | 0.7800 deg/deg | 0.7774 deg/deg | 25 % | PASS | NASA TP-1636 (NTRS 19800016850) fig. 18(a), p. 53; `flight_172.rs:382` |
| Sideslip at 99 kt: rudder per degree | 1.0000 deg/deg | 0.7423 deg/deg | 30 % | PASS | NASA TP-1636 (NTRS 19800016850) fig. 18(a), p. 53; `flight_172.rs:392` |
| Sideslip at 63 kt: bank per degree | 0.6000 deg/deg | 0.5472 deg/deg | 25 % | PASS | NASA TP-1636 (NTRS 19800016850) fig. 18(a), p. 53; `flight_172.rs:381` |
| Sideslip at 63 kt: aileron per degree, both sides together | 0.7000 deg/deg | 0.8004 deg/deg | 25 % | PASS | NASA TP-1636 (NTRS 19800016850) fig. 18(a), p. 53; `flight_172.rs:382` |
| Sideslip at 63 kt: rudder per degree | 0.7500 deg/deg | 0.6591 deg/deg | 30 % | PASS | NASA TP-1636 (NTRS 19800016850) fig. 18(a), p. 53; `flight_172.rs:392` |
| Down elevator that full flap asks for at the same lift, level flight | 10.9060 deg | 7.2461 deg | 4 deg | PASS | NASA TP-1636 (NTRS 19800016850) fig. 11, p. 41-42, c.g. at 28.8 %: 13.3 deg for 40 deg of flap, scaled by NACA Report 664's shift of zero lift to 30; `flight_172.rs:305` |
| Stall held 8 s, idle, 950 kg: least speed | 47.5000 KCAS | 46.7286 KCAS | 2 KCAS | CALIBRATION | NASA TP-1636 (NTRS 19800016850) fig. 23(b), p. 74; `flight_172.rs:203` |
| Stall held 8 s, idle: greatest angle of attack | 18.0000 deg | 19.6017 deg | 3 deg | PASS | NASA TP-1636 (NTRS 19800016850) fig. 23(b), p. 74; `flight_172.rs:204` |
| Stall held 8 s, idle: bank reached, controls still | 48.0000 deg | 54.0161 deg | 20 deg | PASS | NASA TP-1636 (NTRS 19800016850) fig. 23(b), p. 74; `flight_172.rs:205` |
| Stall held 8 s, idle: greatest roll rate | 10.0000 deg/s | 11.1584 deg/s | 6 deg/s | PASS | NASA TP-1636 (NTRS 19800016850) fig. 23(b), p. 74; `flight_172.rs:206` |
| Stall held 8 s, full power, 950 kg: least speed | 41.5000 KCAS | 42.3792 KCAS | 2 KCAS | PASS | NASA TP-1636 (NTRS 19800016850) fig. 23(c), p. 75; `flight_172.rs:208` |
| Stall held 8 s, full power: greatest angle of attack | 20.0000 deg | 19.3298 deg | 3 deg | PASS | NASA TP-1636 (NTRS 19800016850) fig. 23(c), p. 75; `flight_172.rs:209` |
| Stall held 8 s, full power: bank reached, controls still | 38.0000 deg | 59.0107 deg | 20 deg | **MISS** | NASA TP-1636 (NTRS 19800016850) fig. 23(c), p. 75; `flight_172.rs:210` |
| Stall held 8 s, full power: greatest roll rate | 19.0000 deg/s | 6.4107 deg/s | 10 deg/s | **MISS** | NASA TP-1636 (NTRS 19800016850) fig. 23(c), p. 75; `flight_172.rs:211` |
| Idle, c.g. forward, 24 deg of up elevator held 15 s: greatest angle of attack (it does not stall) | 17.0000 deg | 15.7919 deg | 2 deg | PASS | NASA TP-1927 (NTRS 19820008195) fig. 6, p. 7-8; `flight_172.rs:213` |
| Idle, c.g. forward, 24 deg of up elevator held 15 s: bank | 0.0000 deg | 0.3302 deg | 5 deg | PASS | NASA TP-1927 (NTRS 19820008195) fig. 6, p. 7-8; `flight_172.rs:223` |
| Full power, elevator pulled up 25 deg and held: greatest angle of attack | 21.0000 deg | 22.6366 deg | 3 deg | PASS | NASA TP-1927 (NTRS 19820008195) fig. 7, p. 7-8; `flight_172.rs:225` |
| Full power, elevator pulled up 25 deg and held: greatest roll rate | 31.0000 deg/s | 45.8988 deg/s | 15 deg/s | PASS | NASA TP-1927 (NTRS 19820008195) fig. 7, p. 7-8; `flight_172.rs:235` |
| Full power, elevator pulled up 25 deg and held: bank reached | 40.0000 deg | 77.9087 deg | 20 deg | **MISS** | NASA TP-1927 (NTRS 19820008195) fig. 7, p. 7-8; `flight_172.rs:245` |
| Height lost in the textbook recovery, flaps 30 | 230.00 ft | 97.16 ft | 150 ft | PASS | POH fig. 5-3 note: up to 230 ft (recalled); `c172_validation.rs:934` |
| Coordinated stall: wing drop small | 0.00 deg | 1.78 deg | 10 deg | PASS | AFH ch. 5; `c172_validation.rs:964` |
| Uncoordinated (right rudder) stall: the right wing drops past 15 deg | 1.00 | 0.00 | 0 | **MISS** | AFH ch. 5 (cross-control stall); `c172_validation.rs:965` |
| Power-on stall speed below power-off | 1.00 | 1.00 | 0 | PASS | AFH ch. 5 (power-on stalls); `c172_validation.rs:975` |
| Power-on stall, ball centred: wing drop within 30 deg | 0.00 deg | -33.96 deg | 30 deg | **MISS** | POH: conventional stall characteristics (recalled); `c172_validation.rs:985` |
| Turbulence RMS u, moderate, 300 ft | 2.18 m/s | 2.19 m/s | 8 % | PASS | MIL-F-8785C low-altitude intensity (as modelled); `c172_validation.rs:318` |
| Turbulence RMS v, moderate, 300 ft | 2.18 m/s | 2.19 m/s | 8 % | PASS | MIL-F-8785C low-altitude intensity (as modelled); `c172_validation.rs:318` |
| Turbulence RMS w, moderate, 300 ft | 1.54 m/s | 1.56 m/s | 8 % | PASS | MIL-F-8785C low-altitude intensity (as modelled); `c172_validation.rs:318` |
| Turbulence spectrum of w at 0.05 Hz | 1.92 m^2/s^2 per rad/s | 1.87 m^2/s^2 per rad/s | 25 % | PASS | Dryden (NTRS 20190000875 eq. 3); `c172_validation.rs:353` |
| Turbulence spectrum of w at 0.3 Hz | 0.26 m^2/s^2 per rad/s | 0.25 m^2/s^2 per rad/s | 25 % | PASS | Dryden (NTRS 20190000875 eq. 3); `c172_validation.rs:353` |
| Turbulence spectrum of w at 1.5 Hz | 0.01 m^2/s^2 per rad/s | 0.01 m^2/s^2 per rad/s | 25 % | PASS | Dryden (NTRS 20190000875 eq. 3); `c172_validation.rs:353` |
| Category: Reference loading (two front, two rear, 28 lb bags, full fuel) | 1.00 | 1.00 | 0 | PASS | TCDS 3A12 Rev. 89 p. 15: c.g. range and maximum weights, Normal and Utility categories; `c172_validation.rs:1785` |
| Category: Pilot only, 15 gal a side | 0.00 | 0.00 | 0 | PASS | TCDS 3A12 Rev. 89 p. 15: c.g. range and maximum weights, Normal and Utility categories; `c172_validation.rs:1785` |
| Category: Four adults and full baggage: overweight | 2.00 | 2.00 | 0 | PASS | TCDS 3A12 Rev. 89 p. 15: c.g. range and maximum weights, Normal and Utility categories; `c172_validation.rs:1785` |
| Category: Two in the back, full baggage, little fuel: aft of the envelope | 2.00 | 2.00 | 0 | PASS | TCDS 3A12 Rev. 89 p. 15: c.g. range and maximum weights, Normal and Utility categories; `c172_validation.rs:1785` |
| Overweight shows the weight limit | 16.00 | 16.00 | 0 | PASS | TCDS 3A12 Rev. 89 p. 15: 2,400 lb; `c172_validation.rs:1797` |
| Aft of the envelope shows the c.g. limit | 32.00 | 32.00 | 0 | PASS | TCDS 3A12 Rev. 89 p. 15; `c172_validation.rs:1808` |
| Forward c.g. needs more nose-up elevator than aft at 70 KIAS | 1.00 | 1.00 | 0 | PASS | PHAK ch. 10 (effects of c.g. position); `c172_validation.rs:1822` |
| 12 kt crosswind take-off roll, steered: stays within 2 m of the centreline | 1.0000 | 1.0000 | 0 | PASS | AFH ch. 6 (crosswind take-off); `ground.rs:214` |
| 12 kt crosswind take-off roll, steered: heading within 3 deg at 50 KIAS | 1.0000 | 1.0000 | 0 | PASS | AFH ch. 6; `ground.rs:222` |
| 12 kt crosswind take-off roll: the rudder is needed | 1.0000 | 1.0000 | 0 | PASS | AFH ch. 6; `ground.rs:232` |
| 12 kt crosswind take-off roll, feet off: leaves the centreline by more than 5 m or 10 deg | 1.0000 | 1.0000 | 0 | PASS | AFH ch. 6 (weathervaning); `ground.rs:233` |
| Soft-field take-off, flaps 10, 2,400 lb at 44.6 in: off the runway below 55 KIAS | 1.0000 | 1.0000 | 0 | PASS | 172P handbook p. 4-14 and checklist (normal take-off: lift nose wheel at 55 KIAS); FAA-H-8083-3C p. 6-13; `ground.rs:588` |
| Soft-field take-off, flaps 10, 2,400 lb at 44.6 in: the tail stays clear and it climbs through 50 ft | 1.0000 | 1.0000 | 0 | PASS | 172P handbook p. 4-14 and checklist (normal take-off: lift nose wheel at 55 KIAS); FAA-H-8083-3C p. 6-13; `ground.rs:596` |
| Soft-field take-off, flaps 10, two aboard, 2,070 lb: off the runway below 55 KIAS | 1.0000 | 1.0000 | 0 | PASS | 172P handbook p. 4-14 and checklist (normal take-off: lift nose wheel at 55 KIAS); FAA-H-8083-3C p. 6-13; `ground.rs:588` |
| Soft-field take-off, flaps 10, two aboard, 2,070 lb: the tail stays clear and it climbs through 50 ft | 1.0000 | 1.0000 | 0 | PASS | 172P handbook p. 4-14 and checklist (normal take-off: lift nose wheel at 55 KIAS); FAA-H-8083-3C p. 6-13; `ground.rs:596` |
| Full aft stick at idle, flaps 30, at 20 KIAS: the nose wheel stays down | 1.0000 | 1.0000 | 0 | PASS | the elevator's moment against the weight ahead of the main wheels (experience: nose wheel held off to 30-35 KIAS); `ground.rs:434` |
| Full aft stick at idle, flaps 30, at 40 KIAS: the nose wheel comes up | 1.0000 | 1.0000 | 0 | PASS | the elevator's moment against the weight ahead of the main wheels (experience: nose wheel held off to 30-35 KIAS); `ground.rs:442` |
| Nose wheel's share of the weight at rest, 2,400 lb at 44.59 in | 0.1463 | 0.1476 | 0.012 | PASS | statics at the attitude it stands at, the nose tyre 5.3 in below the main ones along the body; wheel base 65 in (172P handbook fig. 1-1), main wheels at 58.2 in (weighing records, UNVERIFIED); `ground.rs:375` |
| Standing on three wheels, 2,400 lb at 44.59 in: nose up | 5.0000 deg | 4.9866 deg | 0.7 deg | PASS | NASA TP-1927 (NTRS 19820008195) fig. 1; `ground.rs:255` |
| Full throttle on the brakes, stick full aft: the nose wheel stays on the ground | 1.0000 | 1.0000 | 0 | PASS | statics: weight and thrust line about the main wheels against the slipstream on the tail; `ground.rs:394` |
| Full throttle, stick full aft from rest, 2,400 lb at 44.6 in: the nose wheel leaves before the main wheels, below 40 KIAS | 1.0000 | 1.0000 | 0 | PASS | FAA-H-8083-3C p. 6-13 (soft-field take-off: back pressure lifts the nose wheel during the roll); `ground.rs:560` |
| Full throttle, stick full aft from rest, two aboard, 2,070 lb: nose wheel still down at 3 kt | 1.0000 | 1.0000 | 0 | PASS | statics about the main wheels with the tailplane's share of the jet from NACA Report 941 eq. 5; `ground.rs:551` |
| Full throttle, stick full aft from rest, two aboard, 2,070 lb: the nose wheel leaves before the main wheels, below 40 KIAS | 1.0000 | 1.0000 | 0 | PASS | FAA-H-8083-3C p. 6-13 (soft-field take-off: back pressure lifts the nose wheel during the roll); `ground.rs:560` |
| Full throttle, stick full aft from rest, aft limit, 2,382 lb at 47.25 in: the nose wheel leaves before the main wheels, below 40 KIAS | 1.0000 | 1.0000 | 0 | PASS | FAA-H-8083-3C p. 6-13 (soft-field take-off: back pressure lifts the nose wheel during the roll); `ground.rs:560` |
| Let go on the tail skid, engine stopped, reference loading, 44.6 in: stands on three wheels | 1.0000 | 1.0000 | 0 | PASS | statics: c.g. ahead of the main wheels at the tail-down angle; TCDS 3A12 Rev. 89 p. 15 (aft limit 47.3 in); `ground.rs:332` |
| Let go on the tail skid, engine stopped, aft limit, 47.25 in: stands on three wheels | 1.0000 | 1.0000 | 0 | PASS | statics: c.g. ahead of the main wheels at the tail-down angle; TCDS 3A12 Rev. 89 p. 15 (aft limit 47.3 in); `ground.rs:332` |
| Parked in a 25 kt crosswind, brakes off: movement from 20 s to 120 s | 0.0000 mm | 0.0000 mm | 0.001 mm | PASS | statics: friction holds below its limit; `ground.rs:161` |
| Parked in a 25 kt crosswind: the nose swings | 0.0000 deg | 0.0000 deg | 0.0001 deg | PASS | statics; `ground.rs:169` |
| Brakes set on a 2 % slope, nose downhill: movement from 20 s to 120 s | 0.0000 mm | 0.0000 mm | 0.001 mm | PASS | statics: friction holds below its limit; `ground.rs:126` |
| Brakes set on a 2 % slope, nose uphill: movement from 20 s to 120 s | 0.0000 mm | 0.0000 mm | 0.001 mm | PASS | statics: friction holds below its limit; `ground.rs:126` |
| Brakes set on a 2 % slope, across the slope: movement from 20 s to 120 s | 0.0000 mm | 0.0000 mm | 0.001 mm | PASS | statics: friction holds below its limit; `ground.rs:126` |
| Brakes off on a 1.5 % slope: movement from 20 s to 120 s | 0.0000 mm | 0.0000 mm | 0.001 mm | PASS | rolling resistance 0.02 exceeds the slope; `ground.rs:140` |
| Brakes off on a 3 % slope: distance rolled in 20 s | 19.6000 m | 19.7383 m | 2 m | PASS | g (slope - rolling resistance) t^2 / 2; `ground.rs:151` |
| Full aft stick at idle, flaps 30, decelerating: nose wheel on the runway at 15 KIAS | 1.0000 | 1.0000 | 0 | PASS | statics: on the tail skid the weight is ahead of the main wheels; the elevator's moment falls with q; `ground.rs:302` |
| Full aft stick at idle, flaps 30, decelerating: nose wheel on the runway at 11 KIAS | 1.0000 | 1.0000 | 0 | PASS | statics: on the tail skid the weight is ahead of the main wheels; the elevator's moment falls with q; `ground.rs:303` |
| 6.00-6 at 28 psi: eq. 23 returns the load from the solved deflection | 4366.0000 N | 4366.0000 N | 1 N | PASS | NACA TN 4110 eq. 23; `ground.rs:63` |
| Cornering power, (L_y + h) K_lambda against the empirical formula | 20.3924 kN/rad | 20.4971 kN/rad | 4.078478600390549 kN/rad | PASS | NACA TN 4110 eqs. 82 and 83; `ground.rs:79` |
| Side force over mu F_z, rolling at 1 deg yaw | 0.1168 | 0.1168 | 0.005 | PASS | NACA TN 4110 eqs. 79, 80; `ground.rs:103` |
| Side force over mu F_z, rolling at 3 deg yaw | 0.3451 | 0.3451 | 0.005 | PASS | NACA TN 4110 eqs. 79, 80; `ground.rs:103` |
| Side force over mu F_z, rolling at 6 deg yaw | 0.6530 | 0.6530 | 0.005 | PASS | NACA TN 4110 eqs. 79, 80; `ground.rs:103` |
| Side force over mu F_z, rolling at 10 deg yaw | 0.9376 | 0.9376 | 0.005 | PASS | NACA TN 4110 eqs. 79, 80; `ground.rs:103` |
| Side force over mu F_z, rolling at 20 deg yaw | 1.0000 | 1.0000 | 0.005 | PASS | NACA TN 4110 eqs. 79, 80; `ground.rs:103` |
| Static lateral stiffness at 1 mm | 67.7472 kN/m | 67.7423 kN/m | 0.6774722740490491 kN/m | PASS | NACA TN 4110 eq. 33; `ground.rs:114` |
| Short period: natural frequency | 6.0300 rad/s | 6.3969 rad/s | 25 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:243` |
| Short period: damping ratio | 0.6850 | 0.5142 | 25 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:244` |
| Phugoid: natural frequency | 0.1810 rad/s | 0.1656 rad/s | 25 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:245` |
| Phugoid: damping ratio | 0.1150 | 0.1442 | 50 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:246` |
| Dutch roll: natural frequency | 3.3800 rad/s | 3.0164 rad/s | 25 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:247` |
| Dutch roll: damping ratio | 0.2030 | 0.1935 | 25 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:248` |
| Roll subsidence: time constant | 0.0805 s | 0.0709 s | 25 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:249` |
| Spiral: root (negative is stable) | -0.0109 1/s | -0.0208 1/s | 100 % | PASS | Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000); `linear.rs:250` |
| Phugoid: natural frequency, Lanchester's sqrt(2) g / V | 0.2078 rad/s | 0.1656 rad/s | 30 % | PASS | Etkin and Reid, Dynamics of Flight, 3rd ed., sec. 6.3; `linear.rs:254` |
| Short period, 31.6 m/s trim power: period (table VI: 1.8 and 1.82) | 1.8100 s | 2.0250 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:408` |
| Short period, 31.6 m/s trim power: time to half (table VI: 0.295 and 0.268) | 0.2815 s | 0.2986 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:416` |
| Short period, 40.7 m/s trim power: period (table VI: 1.58 and 1.64) | 1.6100 s | 1.8045 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:408` |
| Short period, 40.7 m/s trim power: time to half (table VI: 0.235 and 0.217) | 0.2260 s | 0.2458 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:416` |
| Short period, 54.2 m/s full power: period (table VI: 1.26 and 1.33) | 1.2950 s | 1.5082 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:408` |
| Short period, 54.2 m/s full power: time to half (table VI: 0.174 and 0.16) | 0.1670 s | 0.1886 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:416` |
| Short period, 31.6 m/s full power: period (table VI: 1.94 and 1.9) | 1.9200 s | 2.0447 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:408` |
| Short period, 31.6 m/s full power: time to half (table VI: 0.262 and 0.241) | 0.2515 s | 0.2746 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:416` |
| Short period, 31.6 m/s idle power | 1.9250 s | the model did not trim: NotConverged { residual: Residual { linear: 0.0008939262186560912, angular: 0.002507921168655655, attitude: 7.624349737684459e-21, engine: 3.9388782091049033e-14, lateral: 0.004739283965285626 } } | 25 % | **MISS** | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:335` |
| Short period, 54.2 m/s idle power: period (table VI: 1.29 and 1.36) | 1.3250 s | 1.5041 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:408` |
| Short period, 54.2 m/s idle power: time to half (table VI: 0.197 and 0.173) | 0.1850 s | 0.2021 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:416` |
| Dutch roll, CL 1 (31.6 m/s): period (table IX: 4.263 and 4.37) | 4.3165 s | 4.1850 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:445` |
| Dutch roll, CL 1 (31.6 m/s): time to half (table IX: 1.495 and 1.6) | 1.5475 s | 1.2185 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:446` |
| Roll, CL 1 (31.6 m/s): time to half (table IX: 0.162 and 0.174) | 0.1680 s | 0.1171 s | 25 % | **MISS** | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:454` |
| Spiral, CL 1 (31.6 m/s): root (table IX: 43.95 s to double and 57.98 s) | 0.0139 1/s | 0.0265 1/s | 100 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:458` |
| Dutch roll, CL 0.6 (40.7 m/s): period (table IX: 3.402 and 3.416) | 3.4090 s | 3.6291 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:445` |
| Dutch roll, CL 0.6 (40.7 m/s): time to half (table IX: 1.497 and 1.522) | 1.5095 s | 1.2894 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:446` |
| Roll, CL 0.6 (40.7 m/s): time to half (table IX: 0.122 and 0.126) | 0.1240 s | 0.0898 s | 25 % | **MISS** | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:454` |
| Spiral, CL 0.6 (40.7 m/s): root (table IX: 81.27 s to half and 254.85 s) | -0.0056 1/s | -0.0030 1/s | 100 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:458` |
| Dutch roll, CL 0.35 (54.2 m/s): period (table IX: 2.598 and 2.611) | 2.6045 s | 2.9466 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:445` |
| Dutch roll, CL 0.35 (54.2 m/s): time to half (table IX: 1.337 and 1.382) | 1.3595 s | 1.1323 s | 25 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:446` |
| Roll, CL 0.35 (54.2 m/s): time to half (table IX: 0.092 and 0.092) | 0.0920 s | 0.0672 s | 25 % | **MISS** | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:454` |
| Spiral, CL 0.35 (54.2 m/s): root (table IX: 41.7 s to half and 46 s) | -0.0158 1/s | -0.0185 1/s | 100 % | PASS | NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf; `linear.rs:458` |
| Best glide, throttle closed and engine idling | 9.00 :1 | 10.75 :1 | 1 :1 | **MISS** | POH sec. 3 fig. 3-1 (recalled); at 68 kt; `performance.rs:130` |
| Maximum level speed, sea level, full throttle (KTAS) | 123.00 kt | 125.21 kt | 5 % | PASS | 1981 Model 172P Information Manual p. ii, Performance - Specifications: maximum at sea level 123 knots (NTSB docket item 40175286); `performance.rs:94` |
| Take-off ground roll, flaps up, rotate at 55 KIAS, sea level, 2,400 lb | 890.00 ft | 984.08 ft | 20 % | PASS | 1981 Model 172P Information Manual p. ii, Performance - Specifications: take-off ground roll 890 ft (NTSB docket item 40175286); `performance.rs:64` |
| Rate of climb at Vy, sea level, flaps up, 2,400 lb | 700.00 ft/min | 666.94 ft/min | 15 % | PASS | POH fig. 5-7, p. 5-17: 700 FPM at S.L., 15 C, 2,400 lb, 76 KIAS (NTSB docket item 40478291); 1981 Model 172P Information Manual p. ii, Performance - Specifications: 700 FPM (item 40175286); `performance.rs:73` |
| Static thrust at 2,360 rpm, sea level, lbf | 465.0000 | 526.2045 | 70 | PASS | Chen's static pull on a 172 (ZS-MWL, O-320, McCauley 1C160), as cited in propeller.rs; unverified here; `propeller.rs:170` |
| TR 640 propeller at 15, 20, 25 deg, blades attached: worst error in C_T (nothing fitted) | 0.0000 | 0.0019 | 0.005 | PASS | NACA TR 640 figs 2, 6, 8 (propeller 5868-9, Clark Y, 2 blades; charts read to about 0.002); `propeller.rs:153` |
| The same: worst error in C_P, as a fraction (nothing fitted) | 0.0000 | 0.0774 | 0.1 | PASS | NACA TR 640 figs 2, 6, 8 (propeller 5868-9, Clark Y, 2 blades; charts read to about 0.002); `propeller.rs:154` |
| TR 640 propeller, blades stalled: worst error in C_T (section c_l max and plateau fitted) | 0.0000 | 0.0042 | 0.008 | CALIBRATION | NACA TR 640 figs 2, 6, 8 (propeller 5868-9, Clark Y, 2 blades; charts read to about 0.002); `propeller.rs:156` |
| The same: worst error in C_P, as a fraction (stalled drag fitted to the 172's static rpm) | 0.0000 | 0.0865 | 0.1 | CALIBRATION | NACA TR 640 figs 2, 6, 8 (propeller 5868-9, Clark Y, 2 blades; charts read to about 0.002); `propeller.rs:158` |
| Propeller shaft power over the handbook's at its 30 cruise points, mean (pitch datum fitted) | 1.0000 | 1.0036 | 0.02 | CALIBRATION | C172P POH fig. 5-8, p. 5-18 (NTSB docket item 40478291); `propeller.rs:90` |
| The same, root-mean-square scatter over the 30 points | 0.0000 | 0.0298 | 0.05 | PASS | C172P POH fig. 5-8, p. 5-18 (NTSB docket item 40478291); `propeller.rs:91` |

A spin, said plainly: **it spins, steeply, and it recovers.** Held pro-spin controls from a power-off stall (Utility
loading) hold about 24 deg angle of attack over the last turn, about 176 deg/s, about 8,200 ft/min down. PARE stops the
rotation within a turn. NASA measured 145-208 deg/s on a low-wing single (NTRS 19870007382). A 20 s hold costs about
3,100 ft to level flight. What is uncertain about it: "Known defects", 3.

## The air and the weather (`core/src/atmos/`)

The weather is opt-in through `wx` lines in the scenario text. That text is hashed and logged, so a flight replays with its weather. With no `wx` line the air is the calm standard atmosphere it always was, and the sealed fingerprints do not move. The weather reaches the aircraft only through `Env`. `atmosphere()` returns density and the speed of sound from the day's column. `wind()` is the sum of five parts:

- the column's mean wind (a log layer from the 10 m wind, blended into the sounding);
- a von Kármán turbulence field;
- Allen thermals;
- flow over the terrain;
- Vicroy microbursts.

Each part is a pure function of time and position, so the result is bit-identical in WebAssembly and natively. `atmos::span_gradient` gives dw/dy, dw/dx and dv/dx across the span from `Env::wind`. It is the hook for wingspan-scale gusts and is not yet wired into the C172.

Directives:

| Directive | What it sets |
|---|---|
| `wx station <elev m> <QNH hPa> <T C> <Td C> <from> <kt> [z0 m]` | the surface |
| `wx level <h m MSL> <T> <Td> <from> <kt>` | a sounding level |
| `wx gust <kt>` | gusts |
| `wx turbulence <seed> auto\|light\|moderate\|severe` | turbulence |
| `wx thermals <seed> auto \| <w*> <zi>` | thermals |
| `wx land grass\|crop\|forest\|urban\|water\|desert\|snow` | land cover |
| `wx sky <cover 0..1>` | cloud cover |
| `wx microburst <n m> <e m> <peak m/s> <radius m> [height m] [start s]` | a microburst |
| `wx terrain` | flow over the terrain |
| `wx time <unix s>` | the time (for the sun) |

What is modelled:

- **The column:** virtual temperature piecewise linear in geopotential height, with hydrostatic pressure in closed form. The surface is anchored by QNH through the altimeter-setting relation. Air data gives pressure and density altitude, altimeter error, CAS/TAS, stall TAS and carburettor icing (the CAA Safety Sense 14 chart, its edges read by eye).
- **Turbulence:** MIL-F-8785C von Kármán spectra and intensities as a frozen spatial random-Fourier-mode field, advected by the wind. Convective layers add the Lenschow profiles.
- **Thermals:** Allen 2006 updrafts, with strength from the sun (NOAA solar position), Holtslag-van Ulden radiation, Priestley-Taylor sensible heat, land cover, and Deardorff w*. The mixed-layer depth comes from the sounding.
- **Terrain flow:** linear 3-D mountain-wave theory (Smith 1979/1980) by FFT of the baked elevation over 32 km around the start. It gives ridge lift, lee sink and lee waves. Blocking, rotors and wave breaking are not modelled.

Validation (tests in `core/tests/atmos*.rs` print these rows; MEASURED 2026-12-12):

| Item | Published | Modelled | Tolerance | Outcome | Source |
|---|---|---|---|---|---|
| Standard column against the existing ISA | identical | 4.5e-15 relative | 1e-9 | PASS | `air.rs` |
| Altimeter error at the field, QNH 30.30 inHg | 0 ft | 0.0000 ft | 1 ft | PASS | altimeter-setting relation |
| ICAO cold correction, 1000 m above the field, -30 C | 185.0 m | 187.7 m | 3 % | PASS | ICAO Doc 8168 |
| Density altitude, ISA+20 at sea level | 2400 ft | 2275 ft | 6 % | PASS | 120 ft/K rule |
| TAS for 100 KCAS at 8000 ft ISA | 113 kt | 112.4 kt | 1 kt | PASS | E6B |
| Von Kármán RMS and Phi_u, Phi_w at 3000/600/100/20 m, and at 300 ft with W20 25 kt | MIL-F-8785C | within tolerance (Phi_u at 3000 m -29 %) | per test | PASS | MIL-F-8785C |
| Allen check case: r2 at z 280 m, zi 1401 m | 79.4 m | 79.375 m | 0.1 m | PASS | Allen 2006 |
| Allen check case: updrafts per km^2 | 5 | 4.52 | 0.6 | PASS | Allen 2006 |
| Allen core updraft per unit strength, 280 m | 2.739 m/s | 2.739 m/s | 0.01 | PASS | Allen 2006 eqs. 11, 13, 15 |
| w* over desert at noon, zi 1401 m | 2.56 m/s | 2.55 m/s | 0.8 | PASS | Allen 2006 Table 1 |
| Noon sun at 41.07 N, 2024-06-21 | 72.37 deg | 72.39 deg | 0.3 | PASS | geometry |
| Microburst peak outflow, its radius and height | 20 m/s, 1000 m, 60 m | 20.000, 1000, 60 | 0.05, 10, 2.5 | PASS | Vicroy 1991 |
| C172 circling an updraft at idle: change in vertical speed over the air's rise on the path | 1.0 | 1.02 | 0.25 | PASS | energy |
| Ridge: w = U dh/dx at the windward slope | 0.200 m/s | 0.200 m/s | 0.03 | PASS | boundary condition |
| Queney's hydrostatic wave above an Agnesi ridge, 300/654/1000 m | -0.264/-0.400/-0.270 m/s | -0.230/-0.362/-0.296 | 25 % | PASS | Queney 1948; Smith 1979 eq. 4.8 |
| Neutral ridge crest speed U (1 + h0/a) | 8.80 m/s | 8.79 m/s | 0.25 | PASS | potential flow |
| Cloud base, 15 C at RH 90/70/50 % | 204.8/678.6/1282.9 m | 205.5/680.5/1287 m | 1 % | PASS | Lawrence 2005 Table 3 |
| Crosswind 090/15 by `wx` lines against the older `wind` lines: crab, sink at touchdown | -2.01 deg, 135 ft/min | -2.00 deg, 128 ft/min | 1 deg, 60 ft/min | PASS | the same wind both ways |
| Microburst 12 m/s on short final: peak F-factor (500 m average) | 0.105 (FAA alert) | 0.097 | 0.05 | PASS | Bowles 1990 (NASA TM-102665) |
| The same microburst: touchdown short of the no-burst landing | about 300 m | 273 m | 200 m | PASS | energy |
| Gusty crosswind 15G25 in turbulence, scripted pilot, 3 seeds: normal / no crash | none published | 0 / 2 | none | RECORDED | the scripted pilot's limit |
| C172 RMS vertical acceleration, moderate turbulence, 3500 ft, 100 KIAS | 0.305 g (TP-2913's twin 0.216 g, scaled by the plunge gust-load model) | 0.256 g | 30 % | PASS | NASA TP-2913 Fig. 15; Hoblit 1988 |
| Archived hour KHPN 2024-07-24 00Z through `/wx`: T, Td, QNH, 10 m wind at the field | 22.2 C, 20.6 C, 1019.30 hPa, 090/3 | 22.20, 20.59, 1019.30, 090/3.0 | 0.06, 0.06, 0.06, 0.05 kt | PASS | the METAR (IEM archive) |

| Archived hour: the C172's OAT 10 m over the field (the report less 0.08 K of dry adiabat) | 22.12 C | 22.21 C | 0.1 C | PASS | the METAR; `atmos.rs` |
| Archived hour: the C172's intake air, water mixing ratio from the report's dew point | 15.386 g/kg | 15.386 g/kg | 0.05 g/kg | PASS | the METAR; `atmos.rs` |

The OAT gauge used to read the virtual temperature (2.7 K warm at a 20.6 C dew point): a KNOWN MISS until the systems
integration, where `Atmosphere::Gas` gained the dry-bulb `temperature` and `Env` gained `moisture` (the mixing ratio at a
point; Earth with weather derives it from the column's dew point). The C172's intake breathes it every tick, at the
aircraft's height: a climb from 400 to 1,086 m MSL through a column drying aloft takes the intake from 2.624 to
1.976 g/kg, equal to the column's mixing ratio at every snapshot (`atmos.rs`). With weather, the weather's water wins
over a scenario's `dew_point` or `humidity` line; `carb_icing` (saturated air, a training condition) keeps its own.
Without weather the scenario's value holds, fixed at spawn.

In the page (`web/wx/flight.js`, three hooks in `flight-page.js`):

- `?wx=KHPN` flies today's weather at a station; `?wx=live` flies it at the station nearest the start (`/wx?lat=&lon=`, from 7751 AWC stations, falling back up to 3 stations within 300 km).
- `?wx=<preset>` flies a preset.
- After the fetch the link is rewritten to `wx=KHPN@<hour>Z&wxs=<record>`, so it replays without `/wx`.
- The briefing panel shows the METAR, TAF, density altitude and cumulus base, and has a "Fly today's weather at" box.
- Land cover for `/wx` comes from NLCD 2021, majority per 0.1 deg (`web/wx/land.js`, 29 KB).
- The renderer gets the core's thermals through `web/wx/thermals.js`. It is the same hash and placement, and w agrees to 1e-16. Clouds sit at the LCL. `window.gradsimWx.cumulus(t, box)` lists them.

Not yet:

- No wake turbulence.
- The span hook is not in the C172; the flight-dynamics agent has it.

## Rules the code enforces

- **Frames are types.** `V<Body>` and `V<Inertial>` cannot be mixed; `Rot<A, B>` only applies to `V<A>`.
- **Same bits everywhere.** All transcendental maths goes through `num` (pure-Rust `libm`).
  `clippy.toml` forbids `f64::sin` and friends. `check.sh` flies in WebAssembly and replays natively.
- **No hard-coded layouts.** Hosts read field names, control order, status labels and error codes
  from the schema the core exports. The wire layout and schema come from one table in `snapshot.rs`.
- **Parse, don't validate.** `Controls`, `Geodetic`, `Dt` and `Log` can only be built from valid input.
- **Errors are values.** Nothing in the core panics on bad input.

## Aerodynamics

Wings and tail are strips. Each computes its own local velocity (including the aircraft's rotation),
its own angle of attack, and its own lift, drag and stall. Stability derivatives are not inputs:
`tests/aero.rs` measures what emerges and compares it with JSBSim's `c172p` and Roskam.

Corrections on top of plain strip theory, each from a named source:
elliptic spanwise loading and roll relief (lifting-line theory), Helmbold lift slopes,
wing downwash on the tail, a Munk moment and crossflow drag for the fuselage, and extra effective
dihedral for high-wing interference (DATCOM estimate).

Calibrated rather than predicted (and labelled so in the tests): wing `cl_max`, a 1 degree wing rigging
datum, fuselage and windmilling-propeller drag, tailplane incidence, the propeller thrust curve.

## The baked world

`bake/bake.py --out web/world` writes three things, and nothing downstream reads a raw agency format:

| File | Source | Contents |
|---|---|---|
| `<tile>-<sha>.simtile.bin` | USGS 3DEP 1/3 arc-second DEM, NOAA GEOID18 | Heights above the ellipsoid at 1 arc-second, plus a geoid lattice for altitude above sea level |
| `de440-<...>.bin` | JPL DE440 | Raw 32-day ephemeris blocks, about a year of them |
| `world.json` | FAA NASR 28-day cycle | Airports, runways and runway ends in the tile with their visual aids as raw NASR codes and meanings, and every input's URL, hash or byte range |

Inputs are read by HTTP range request where possible (a 25 km tile takes seconds, not a 450 MB download).
Outputs are content-addressed and verified by `bake/verify.py`. A flight log names its terrain by fingerprint,
and replay refuses the wrong tile.

The Sun and Moon are computed live in the page for the aircraft's position by `@ephem/core`
(github.com/ivarvong/ephem, MIT), vendored at a pinned commit by `bake/vendor_ephem.sh`.
`smoke.mjs` checks the vendored copy against a value recorded from the live ephem API.

## Reference data

`oracle/jsbsim_ref.py` regenerates `oracle/ref.json` from JSBSim (`pip install jsbsim`).
Handbook figures in `tests/performance.rs` are the Cessna 172P specifications at 2400 lb.

## The cockpit

`web/instruments.js` is the pure instrument model (no DOM, tested in node by `test/instruments.test.mjs`):
snapshot fields in, what each 172P instrument would show out. `web/panel.js` lays the panel out
(`layoutPanel`, pure, tested by `test/panel.test.mjs`) and draws it; `cockpit_check.py` checks it in headless
Chromium at 393x852 and 852x393 (DPR 3) and 1280x800, and writes screenshots to `shots/` (not committed).

| Instrument | Senses (snapshot field) | Model | Source |
|---|---|---|---|
| Airspeed | `impact_pressure` (pitot minus static) | Calibrated airspeed: the isentropic pitot relation inverted at ISA sea level. No position error (the POH's KIAS/KCAS table is not modelled), so KIAS = KCAS. Arcs white 33-85, green 44-127, yellow 127-158, red line 158 KIAS | Cessna 172P POH Fig. 2-2; ICAO Doc 7488 |
| Altimeter | `static_pressure` | ISA barometric relation above the Kollsman datum; 29.92 is the standard datum, 1 in. = 925 ft near sea level (hydrostatic). Menu: -/+ 0.01, STD, QNH | ICAO Doc 7488; PHAK ch. 8 |
| VSI | `static_pressure` (as pressure altitude) | First-order case leak, tau 2.5 s (CHOSEN: 3 tau inside the handbook's 6-9 s), advanced by ticks, exact for piecewise-linear altitude, so the same at any frame rate | PHAK ch. 8 |
| Attitude | `roll`, `pitch` | A perfect vertical gyro | |
| Heading | `heading` + NASR `magnetic_variation` (HPN 13W) | Magnetic, no drift; labelled TRUE if the airport has no variation | FAA NASR |
| Turn coordinator | `roll_rate`, `pitch_rate`, `yaw_rate` | Rate of turn by the Euler kinematic relation; standard rate 3 deg/s at the 2-minute index | PHAK ch. 8 |
| Ball | `specific_force_y`, `specific_force_z` | Sits where apparent gravity points; the tube is an arc, so its place is its tilt | PHAK ch. 8 |
| Tachometer | `throttle`, `true_airspeed`, density ratio | ESTIMATE (the core has no engine speed): constant-torque engine against a fixed-pitch propeller, static 2300 RPM, calibrated to about 2700 at full power and 100 KTAS; red line 2700 | 172P POH |
| Trim | `trim` | The trim being held | |

Schema 4 added those fields to the WIRE table (`static_pressure`, `impact_pressure`, body rates, specific force, held
`trim` and `throttle`). They are observations: the smoke flight's fingerprint is still `67096010c2a615ad`.
No flap indicator: the core has no flaps.

**Three layouts.** Portrait (a phone held upright) in the outside view (the default there): a VFR pilot flies by the outside view, so the instruments keep to
its edges: speed and altitude tapes either side of the boresight with a VSI scale on the altitude tape, small turn,
attitude and heading dials above the horizon, RPM and trim under the speed tape; a band in the middle where the runway
sits on final (`layout.runway`) is never painted. Buttons sit in one 48 pt row under the thumbs (two trim buttons
under the right thumb, the lever above them). Portrait in the cockpit view: the airframe's panel fills the screen under
the glareshield, so the six flight instruments go on it in two rows (airspeed, attitude, altimeter; turn coordinator,
heading, vertical speed) with RPM and trim under them and the lever beside them (`layoutPanel` with the sill's screen
height). Landscape and desktop: the classic six instruments in a row along
the bottom, then tachometer and trim, between a button column on the left and the lever on the right; the
instruments can be switched off (menu or I). Everything else (reset, start on runway or final, time, replay, log,
layers, altimeter) is in the menu (M); Space pauses. Safe-area insets come from `env()`; page zoom, scrolling,
selection and callouts are blocked except inside the menu and log; orientation changes and resizes relayout without
a reload. Night palette from the end of civil twilight (Sun below -6 degrees, 14 CFR 1.1 "night").

**The PAPI.** Four light housing assemblies per runway end that has one, in the scene and nowhere else: there is no
overlay and no minimum size. Siting is AC 150/5340-30J (`aids.js papiUnits`: inboard unit 50 ft from the runway edge,
25 ft apart, at the distance the published angle and threshold crossing height give; the angle, height and side are
the baked FAA data's). Each unit is a modelled box on three frangible legs (`gfx/lha.js`, AC 150/5345-28H 3.2.2 and
3.2.3.1: at most 40 in high, International Orange), lit by the scene and in the shadow cascades. Photometry is that
AC's: aimed 2 deg 30', 2 deg 50', 3 deg 10', 3 deg 30' for a 3 degree path; white above the unit's angle and red
below, the change taking 3' of arc at the beam's centre and 5' at its edges (3.2.1); 15,000 cd red and 30,000 cd
white at the centre falling along Figure 3-1's isocandela contours (`gfx/photometry.js papiIntensity`; white over red
is the figure's minimum of 2); all of it by day, 5 per cent at night (3.3.6, 3.3.8). It is drawn as every other point
light: illuminance at the eye through the air, a core and the CIE glare of what the display cannot show
(`gfx/glare.js`). The core is laid over the angle a pixel subtends at the viewer's eye (the W3C reference pixel,
0.0213 degrees per CSS pixel) where that is smaller than the scene's pixel, because a wide field shown small would
otherwise spread a point over many times the solid angle the viewer's eye gives it; that is what makes the lights
readable at 4 NM by day. A unit inside 2 NM is several times brighter than the display's white: its core then widens
with its light conserved, as far as the eye's own blur disc (0.045 degrees, the narrow term of the CIE glare
function, in the scene's angles), instead of clipping in one pixel, and it takes the place of what is behind it by
the share the true sum gives it, so red stays red over sunlit grass. A white's widened core is drawn with its light
conserved (it was driven eight times over until 7 December 2026, which joined the white pair at night); a signal
colour keeps its hue. A light is exposed for the retina it lights, not for the dark round it (the table above), so
at night, when a unit a mile off is 13,000 times the frame's white, the four units are still four lights with soft
halos. The four units are four lights at 1 NM, merging pairs at 2 NM and one bar at 4 NM. Runway
edge, approach and REIL lights are off by day in clear weather (JO 7110.65 3-4-10) unless the Menu's "Runway lights
by day" asks for them (kept on the device; `renderer.runwayLightsByDay`); the PAPI is always on.

**Cost.** One 2D canvas over the scene, backed at up to 3x (the scene stays at 2x). Faces are rendered once per size
and palette; each frame the model runs and only the elements whose value changed, quantised below half a pixel of
needle travel, are cleared and redrawn. Measured by `cockpit_check.py` in headless Chromium with software rendering
on this build machine (not an iPhone or an M3): on a steady final 0.4 elements redrawn a frame, 0.09-0.13 ms a frame
for model plus drawing; everything redrawn 0.15-0.30 ms; nothing changed 0.003-0.007 ms. These times are JavaScript
and command recording; rasterising and compositing happen on the GPU and are not in them. SVG was not built to compare.

**Known limits.** The core's standard atmosphere is a function of height above the ellipsoid, not sea level, so at
29.92 the altimeter reads about 105 ft below the field elevation at HPN (geoid -32 m); QNH (30.03 here) corrects it, as
a real setting would. No pitot-static position error, no turn-coordinator roll-rate response, no ball damping, no
VSI reversal. The wet compass has the handbook's northerly turning error (lead or lag about equal to the latitude)
and the acceleration error, on a lagged card; the degrees per g of the acceleration error are an estimate. The
directional gyro drifts at earth rate and is set to the compass with K. The attitude indicator follows the aircraft
and erects toward the apparent vertical. The core now computes all of these itself (`c172::instruments`, snapshot
fields `compass`, `turn_needle`, `ball`, `suction`, `attitude_*`, `heading_indicator`); the cockpit's own versions
should read those fields instead.
The tachometer is an estimate. The 172P tachometer's green arc (2100-2700 RPM) is from the 172N figure and STC
supplements; the 172P POH figure itself was not checked. The PAPI's intensity beyond Figure 3-1's last contour (10 degrees of azimuth) is extrapolated to zero, not measured.

## Known gaps

Checked against the code on 12 December 2026 (branch validation-page). The previous list still named flaps, ground
effect, the slipstream, torque, a blade-element propeller, static friction and wind as missing. All of them have been
modelled for weeks ("The Cessna 172P", "What is modelled"), so those lines are gone. What is left was checked one by
one. The per-row evidence is the validation table (gradsim.com/validation).

- **World:** flight in three regions (Westchester, Republic and Brooklyn: `web/world/regions.json`, mode `flight`);
  New York City and the CONUS layer are observation only (see "Regions and observer mode"). NAD83 is treated as WGS84
  (about 1 m). Surface depth is measured vertically, not along the normal. No CIFP procedures yet.
- **Approach start:** the core can only start an airborne aircraft level with zero pitch, so the Cessna's start on
  final is flown to its trimmed state in the flight's first twelve seconds ("Starting on final"). Hands off after
  that, the engine's torque rolls the aircraft left at up to a degree a second, as from any start: the pilot keeps
  the wings level (the auto-rudder centres the ball; it does not level the wings). A position link below the cruise
  heights still starts level with the old approach power and trim (0.25, +0.20).
- **Aerodynamics:** no downwash lag (the tailplane sees the wing's downwash of the same instant). The Cessna's inertia
  is diagonal (no product Ixz; the SR-71's has one).
- **Time:** gear springs bound the timestep, so time warp needs an on-rails mode. The log records the UTC
  epoch, but physics does not use it yet.
- **Renderer:** clouds are procedural. In flight the Moon is drawn three times true size (in observer mode at its true size, from its albedo map). See Rendering, Known limits, and The ground and the airport (slice 8), Known limits.
  The surface lighting still allocates a few small arrays per frame (`lighting()` in `render.js`, the snapshot object).
- **Airport environment:**
  - Not drawn: the airport beacon (NASR gives its colour and schedule but no position), ALSF and other approach light types, VASI and other
    non-PAPI glide slope indicators, taxiways and their lights, signs, wind indicators. `parseRunway` lists what it skips.
  - Markings follow the minimum of AC 150/5340-1M Table 2-1 for the NASR marking code, using the code as a proxy
    for the approach category. Remarks such as "RWY 11 AIMING POINT MARKINGS" are carried in `world.json` but not acted on.
  - Designator glyph interiors are traced from Figure A-6 by eye; the centreline's midpoint adjustment is simplified;
    the displaced-threshold arrowhead width and row position are approximate.
  - The PAPI is sited by the AC's formula from NASR's TCH, angle and average runway gradient; the real units' positions
    are not in NASR. Height group 4 aiming (35'/15') is never used.
  - Lights sit 0.4 m above the DEM, including approach lights that really stand on stanchions in a plane.
    Bidirectional lights seen side-on show the colour for whichever end the eye is nearer along the runway.
  - Since slice 8 light intensities and beams are photometric (AC 150/5345-46F, JO 7110.65 steps); MALS lamps, flashers and the PAPI's intensity are CHOSEN where no AC gives a figure. Colours are CHOSEN inside the aviation colour boundaries.
    The REIL and MALSF flash rates are chosen, not taken from a standard.
- **Platform:** no Durable Object yet.
- **World around the airport:**
  - Only the terrain tile's extent: the Hudson (west of W73.85 here) and Long Island are outside it.
  - Bridges are not modelled: 3DEP is bare earth, so a road is draped on the valley or the water under its bridge and stays visible
    only because roads are drawn towards the eye. That depth bias grows to 0.5 m plus 2.5e-7 times the distance squared (25 m at 10 km),
    so at long range a road just behind a ridge can show through it.
  - A divided highway is two TIGER lines, one per carriageway. Ramps (S1630) and local streets (S1400) are not drawn.
  - Water levels are the DEM's, not a gauge's; no tides. A shore triangle of the coarse mesh can leave a strip up to one coarse cell
    (about 100 m) wide outside the NHD polygon where the lowered bed shows. Islands cut by the tile edge would be dropped (none here).
  - Land cover is 30 m NLCD resampled to the 1" nodes; the season is a simple model of the date (gfx/season.js), applied to a summer photo.
  - The water's waves and glint assume a CHOSEN 2 m/s breeze; they do not follow the scenario's wind, which the
    flight model does fly in. Night lights are illustrative; there are no car lights.
  - MRLC's WCS 2.0 time subsetting failed with a server error; the bake asks WCS 1.0.0 for the 2025 coverage with `time=`.
