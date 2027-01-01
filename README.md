# gradsim

A physics simulator in the browser. The kernel is a deterministic rigid body. Airplane mode is one vehicle on it:
a Cessna 172P or an SR-71A out of Westchester County (HPN) or Beale (KBAB). Orbit mode is the kernel
with a point-mass planet and nothing else, the same sandbox the kernel tests fly. The world is public data. The
sky is JPL DE440. The same inputs give the same bits in the browser and natively, and every flight can be replayed.
The page uses ES modules and draws with WebGPU only. Serving the source tree requires no build step.

The empty URL is the Cessna on the runway, seen from the seat, with one Flight sheet over it: airplane, start, weather, time, Fly. A scene is a URL: mode, place or lat/lon/height, time, camera, vehicle and start,
time rate. The contract, the examples (Ohio, and why a Cessna cannot fly that shadow), and the limits of the bake
are `docs/deeplinks.md`. `POST /mcp` on the Worker builds and reads those URLs. It stores nothing.

**Live: https://gradsim.com**

![Final approach to runway 16 at Westchester County](docs/hpn-chase.jpg)

**Graphics.** Everything is drawn with WebGPU; there is no other renderer. A browser without it, or whose graphics chip is refused, gets a page that says which browser and version has it (`web/webgpu.js`), before anything large is downloaded. The flight's renderer is `web/lab/hero/` ([its README](web/lab/hero/README.md)); orbit uses the small helper `web/gfx/simple-gpu.js`. `?quality=low|medium|high` sets the internal resolution. The WebGL2 renderer that came before is in the history up to 3744ce2, with its documentation in this file there.

**Watch a training flight.** Run `./check.sh --practice` and then `python3 tools/watch_practice.py`. Open the printed local address to watch the C172 fly a Westchester circuit, a power-off 180 or the Jackson Hole ILS 19 final in synthetic weather. The player sends recorded pilot commands through the dual controls. Use **Panel**, **Power** or **Radios** to look closer while the recording runs. Click the same button again to return. Use **Take over** to fly from that instant. Training layers are opt-in. See the [flight checks and limitations](docs/cockpit-quality.md#practice-flights).

**C172 cockpit.** One geometry, one set of dial and radio artwork and one set of control animations (`web/lab/hero/aircraft/c172/`), in every region and any weather.

**Cockpit checks.** Run `./check.sh --dials` before reviewing changes to the seat, panel, lighting or resolution. Inspect both [cockpit contact sheets and the acceptance checklist](docs/cockpit-quality.md). This check runs first in the GPU browser suite.

**Flight startup.** Run `.venv/bin/python tools/flight_startup.py --compare` with Chrome, WebGPU and Playwright. It loads the Westchester final in fresh browser contexts, flies a 200 ms model turn, then hands the throttle to the keyboard. The physics fingerprints must match with training layers off and with workers unavailable. The JSON output reports milliseconds. In the browser performance timeline, `sim:frame1` marks submission and `sim:hero-frame1-gpu` marks completion of the first WebGPU submission for the view. Neither measures display presentation. The `sim:prepare-*` jobs overlap, so their durations do not add up to load time.

The [cockpit](docs/hpn-cockpit.jpg) and a [panel scan](docs/hpn-panel.jpg) at 1440 × 900. To reproduce the forward view, open `/?mode=flight&start=final&pilot=dual&t=2026-12-20T18:54:52Z` on the local server. Add `&view=chase` for the exterior. The optional high-resolution world bake requires a server that maps `/lab/hero/world/data/` to the external data directory and `&worlddata=1` in the URL.

**Aircraft and pilots.** See [the platform review and migration plan](docs/aircraft-platform.md). The current installations are `?vehicle=c172&installation=analog` and `?vehicle=sr71&installation=tdi`. Add `&start=final&pilot=dual` for turn-based model control outside checkrides. A human can take over with the button or flight inputs. Use the button to hand back. Hiding the page ends the turn and pauses; the program keeps the seat, so it also works from the browser's console.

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

**C172 close views.** Tap a part of the panel, or press F2 for instruments, F3 for power and trim, or F4 for radios. Repeat the same key, press Escape or choose Return to restore the previous view. The simulation keeps running. Drag the throttle or mixture up to push in, pull the flaps down through the detents, tap carb heat, or roll the trim wheel down for nose-up trim. Drag vertically or scroll on the altimeter setting, OBS and NAV 1 tuning knobs. NAV 1 steps through the simulator’s stations in VOR and ILS modes. Tap the left gyro knob to sync to the compass.

A model can tap `look.panel`, `look.power` or `look.radios` and read `flightDeck.read().focus`. Looking with these keys during a model turn leaves the model flying. Manipulating hardware takes over. A close view changes only the camera and pointer targets. For WebGPU performance investigation, add `gpuTrace=1` to a flight URL and inspect `sim.inspect("hero").gpuSample`. With timestamp queries available this reports the GPU span and each pass’s start and end time in milliseconds. Passes may overlap.

Run `.venv/bin/python tools/trace_practice.py` for all three live flights through rollout, or append `runway`, `power180` or `ils` to isolate one. It starts installed Chrome on Metal with the high tier and native 2560×1600 scene and canvas. The training instruments are enabled explicitly. The trace checks new canvas submissions on every frame from control release through stop, including any pacing changes. It exits nonzero for a missed refresh, a gap over 17 ms, loss of quality or a failed landing check. JSON traces and stopped cockpit images go to `out/flights/native/`. WebGPU pass timings overlap. WebGL fence latency includes queueing and polling. These timings measure browser rendering. Display scanout is outside the trace.

Run `.venv/bin/python tools/flight_report.py out/flights/native/{runway,power180,ils}.json` to build `out/flights/report.html`. Pick a flight and click either plot to line up a missed frame with the pilot’s inputs.

To test a moving C172 on final, run `.venv/bin/python gpu_trace.py --pace --min-fps 59 --output out/flight.json`. This uses installed Chrome, checks native resolution and counts new pictures over ten seconds after loading. The default viewport is 1440×900. Change it with `--width` and `--height`. The WebGPU pacer samples GPU timestamps even when tracing is off.

For the native 2560×1600 WebGPU check, run `.venv/bin/python gpu_trace.py --width 2560 --height 1600 --pace --seconds 20 --min-fps 59 --max-p95-ms 17 --output out/native.json`. This pins the high tier and checks the output canvas and internal targets on every refresh. The trace counts new frames submitted by the page. GPU passes can overlap, so use the first-to-last timestamp span for the whole frame. In an interactive flight, `?mode=flight&quality=high&start=final&fps=1` keeps the full scale up to the pixel cap.

**Practice flights.** For the C172, open one of the addresses below, or `start=downwind`. Press R to repeat. Downwind begins abeam the 1,000 ft target at 85 KIAS, clean and 1,000 ft above threshold elevation. The power-off exercise closes the throttle at handoff. Both starts use an illustrative left pattern 0.55 NM from centreline. Power remains available for a go-around or another lap.

- `?mode=flight&start=power180&show=energy,pattern` starts with two optional learning aids. The local client also accepts `--start power180 --show energy --show pattern`.
- `?mode=flight&place=kjac&start=ils&wx=marine-layer` starts on the simulated ILS 19 final segment 5.5 NM out. NAV 1 is tuned. Q toggles heading and pitch hold. There is no automatic beam capture, published RNAV procedure, missed approach sequencing or terrain clearance guidance. Weather here is a synthetic overcast and mist preset. See [data and limits](DATA.md#jackson-hole).
- **Energy height** expresses mechanical energy per unit weight in feet. It adds height above the runway target to true airspeed squared divided by twice standard gravity. The rate uses up to two seconds of simulation time. Some kinetic energy must remain at touchdown. Wind, turns, configuration and drag affect range, so this figure alone cannot tell you whether you will reach the runway.
- **Circuit and landings** plots the track with the runway pointing up. The latest touchdown shows distance short or long and lateral offset. A departure above 100 ft rearms counting. The model receives the five latest contacts without the map polyline.
- **Training layers** start off. Enable each independently in Programs, with `show=energy,pattern,approach,ils` or with repeated `--show` arguments. Only enabled layers appear under `flightDeck.read().training`. The field is absent with all four off. These cues have no effect on controls or physics.
- **Approach geometry** uses the selected landing threshold and the same crossing height and visual slope as the approach spawn. The virtual aim point is the intersection of that slope with threshold elevation. The display shows its offset past the threshold and the remaining distance along the runway axis. The angle to aim uses horizontal range including lateral displacement. It does not predict where a flare will end.
- `lateralFt` and `driftKt` are positive right. `closingKt` measures motion along the runway. `pathErrorFt` is positive above the reference line. `pathErrorRateFpm` combines vertical speed with along-track closure times the reference slope. A positive rate means the aircraft is moving upwards relative to the line. `pathRateFpm` is the vertical speed that would maintain the current offset. Path cues blank on the ground, past the aim point or while moving away.
- **ILS monitor** uses the simulator's navigation model as a separate receiver for the target runway. It leaves the installed radio alone. The feed gives normalized needle positions from −1 to +1, displayed as percent of full scale. Positive localizer means needle right. Positive glideslope means needle down. Invalid channels show FLAG and return null. This is simulated needle data, without RF waveform modeling.

**Controls.** Touch: drag anywhere to fly; the throttle is on the right edge, flaps and trim at the bottom. The finger's
stick is a hand on a yoke (`web/pilot.js stepHand`): the circle's edge is the throw the airspeed leaves (the keys'
own authority, all of it at rotation speed and less as dynamic pressure grows; in pitch 0.70 of it, chosen from a new pilot's flare), the stick follows the finger on a
0.06 s time constant and returns to the trimmed position when the finger lifts (in pitch over a second; in the flare, low and at idle, a pull let go is held until the wheels are down or power is added, so a thumb lifted there does not drop the nose); the auto-rudder is on, and no finger,
brake or trim rocker stays held when the page is hidden or loses the window; BRAKE held on for a second after the stop stays on until it is tapped, and slowly on the ground a sideways drag
steers the nosewheel. SYS has the airplane's autopilot, which Q switches too, and faster time under it (`docs/country.md`). Keyboard:
arrows stick, W/S throttle, A/D rudder, B brake, `[` `]` trim, G/Y flaps, Space pause, C view, F runway or final,
Q autopilot, P replay, M the Flight sheet. **Flight** has the airplane, the start, the weather, the time and where it is going; Start over,
Replay, Copy link; and Settings (view, sound, controls and every key, your height, camera motion, usage data, About).
**Programs** has your own programs, the examples and the training displays. The sky and orbit are at their addresses. URL parameters: `?mode=flight`, `?vehicle=sr71`, `?place=kbab|bkl|kjac`, `?mode=orbit`,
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
cross-target replay fingerprints (minutes). `./check.sh --browser` adds the headless-Chrome flights, layout,
budget and page checks on this machine's GPU (25 to 40 minutes). Needs Rust with `wasm32-unknown-unknown`, Node 22 or newer, and for
`--browser` the installed Chrome and Python 3 with Playwright, numpy and Pillow. The Tape extensions run too when `TAPE_DIR` (a checkout of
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

## Programs

Autopilots, instruments and towers are programs: small WebAssembly files that the page loads, meters and can stop, through
one interface that the SR-71's stability system uses too. The Cessna's autopilot is the airplane's own equipment (SYS, Q); a program called `autopilot` takes its place. Menu, Programs. To write one: [docs/programs.md](docs/programs.md);
why it is as it is: [docs/programs-design.md](docs/programs-design.md). `node programs/run.mjs` flies one without a browser.

## Extensions in Tape (local experiment)

`tape/` holds three programs in [Tape](https://github.com/ivarvong/tape) and a small in-process host.
Set `TAPE_DIR` to a Tape checkout and `NODE25` to a Node 25 binary and `./check.sh` runs them.

- `recorder.tape`: a flight recorder service. Flights begin once, rows arrive in numbered chunks, and every
  write can be sent again safely. The log read back replays natively bit-for-bit.
- `autopilot.tape`: a pure two-axis autopilot with no capabilities, asked for stick positions 30 times a second.
  The simulator records what it flew, so the flight replays without the autopilot. The page flew it until `programs/autopilot.rs`
  took over, which is now an example, the heading hold; `test/programs-builtin.test.mjs` holds the two to the same integers.
- `sr71.tape`: the SR-71A's SAS and autopilot, asked for surface commands 30 times a second (see "The SR-71A"); now `programs/sr71.rs`, held to it likewise.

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
| Host | `web/sim-host.js`, `world.js`, `sky.js`, `aids.js`, `lab/hero/`, `index.html` | Core loading, recording, replay; the baked world and its geodesy; live Sun and Moon; what a pilot sees of an airport; the WebGPU scene; input |
| Bake | `bake/bake.py`, `bake/verify.py`, `bake/vendor_ephem.sh` | Public source data in, immutable world files out |

## The world's data

### The airport environment

`bake/bake.py` carries what NASR publishes about each runway and runway end that a pilot can see, keeping the
raw code next to its meaning from the NASR record layout shipped in the same zip (`APT DATA LAYOUT.pdf`,
hashed in `world.json` under `sources.nasr.code_tables`): marking type and condition, edge light intensity,
approach lights, REIL, centreline and touchdown-zone lights, the visual glide slope indicator, glide path angle,
threshold crossing height, displaced thresholds, the beacon's colour and schedule, and remarks verbatim.
A code the layout does not define keeps `"meaning": null`.

`web/aids.js` is the pure model of what the pilot sees (no GPU): markings as polygons, lights with the colour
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

## Rendering

`web/lab/hero/README.md` is the renderer's own document: frame, units, passes, budgets, the world and aircraft modules.
`docs/frame-slo.md` is what the page promises about frames and how that is measured. `docs/phone-picture.md` is the phone's
sizes and the checks that judge the finished picture.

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
- **Controls**: Menu, AP, weather, Systems and Pause at the top; brake and the flap lever's four detents under the left thumb; the
  trim rocker (with its scale) and the throttle lever (detents each quarter, the percentage on the knob, and beside
  the thumb while it moves; docs/phone-picture.md) under the right.
  The Systems sheet: mixture, carburettor heat, magnetos, starter (held), fuel selector, as switches with states, and the
  readings. The flight opens under a sheet with a Fly button; the data's credits are under Settings, About.
- The SR-71's switches take the flap selector's place in the thumb row; its own text readout is unchanged.

### Frame time

Menu, Graphics, "Frame time", or `?fps=1`: the median, 95th and 99th percentile of the interval between animation
frames over the last 4 s (from requestAnimationFrame timestamps, `web/gfx/frametime.js`), with the tier; a second line with
the scene target's size, its scale against the tier's and the governor's state; a third with the longest frame of the
last 4 s and the three largest parts of the main-thread work of the callback before it. GPU time is not in the parts:
the frame budget (`?budget=1`, `docs/frame-slo.md`) has it, feature by feature.

## Regions

The world is a set of named regions (`web/world/regions.json`), each data plus a manifest (`world.json` format 3).
Westchester (`hpn`), Beale (`kbab`), Cleveland (`bkl`) and Jackson Hole (`kjac`) can be flown; the renderer draws what a
region's manifest lists and derives the rest from its terrain, photograph and land cover (`web/lab/hero/data/region.js`).
Outside a region the ground is the continental base (`web/world/conus/`). Products shared by regions (the DE440 blocks, the
star catalogue) are kept once, in `web/world/`, and referenced as `../`.

Watching the sky from a place: `?place=nyc` is New York from the 88th floor of One World Trade Center, with the lidar's city, lit
windows and the Moon's own face over it; the airports can be watched from too. It is the flight's renderer with nothing flying
(`web/observer-page.js`, `web/lab/hero/README.md` "The sky page"). A place with no region of its own (`place=conus`) says that it is not
drawn (`web/webgpu.js`). The Sun's, Moon's and stars' places are the vendored DE440 ephemeris's (`docs/almanac.md`).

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
autopilot is not flown in the benchmark); GPU time from WebGPU timestamp queries when the browser has them
(else the report says `gpuTimer: false`); draw calls and vertices from the page's own
counters. Per tier and scenario: median, p95, p99, max, frames over 16.7 ms and over 33.3 ms (+1 ms tolerance), the five
worst frames with their three largest parts. Device facts: user agent, devicePixelRatio, screen, canvas and scene size,
the adapter's name and limits, cores, memory hint, and GPU memory by
the page's own accounting (textures and buffers from the formats it asked for; not what the driver adds).

Output: the summary on screen (portrait-friendly, for a screenshot), the JSON (schema `sim-bench/1`) copied to the
clipboard (or with Copy JSON) and offered as a download, and a one-line verdict per tier: "holds 60 fps" (every
scenario's p95 within 16.7 ms + 1), "near 60 fps" (medians within, p95 under 25 ms), "about 30 fps", "under 30 fps".
`node tools/bench_compare.mjs before.json after.json` prints each statistic's change, warning when the devices or the
flights differ. Quick runs: `&benchTiers=low,high&benchFrames=20`.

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
- **SAS and autopilot as a program** (`programs/sr71.rs`, before that `tape/sr71.tape`, whose numbers it has at every call): pitch, roll and yaw dampers (yaw with lateral
  acceleration feedback), heading hold by bank (30 degrees), pitch-attitude hold and Mach hold by pitch (the Tape
  one also has the manual's 450 KEAS climb schedule, which the page never offered). The simulator records
  only the surfaces it flew and the flight replays without the program. For the Tape one, a JavaScript twin
  (`tape/sr71-flight.ts`) and a Rust twin (`core/tests/sr71/law.rs`) agree with it to the bit: 3 900 of 3 900
  calls in flight, and the 300 calls recorded in `tape/sr71-law.json` replayed by both.
- **Call rate**: 30 calls a second, every 4 ticks of simulated time. Measured (`sas_call_rate`): the SAS-on Dutch
  roll at Mach 3 is 1.65 rad/s, damping 0.389 at 30 Hz, 0.385 at 15 Hz and 0.380 at 10 Hz, so 30 Hz has a wide
  margin. The page calls it between ticks and flies its answer for those four ticks, so the law runs at 30 Hz of simulated time whatever the frame rate
  (`test/flight-page-sr71-takeoff.test.mjs`: the same take-off at 60, 15 and 10 frames per second).
- **Rotating on the keys**: the nose-up key's throw is 0.40 of the stick for this aircraft (`web/pilot.js` `YOKES`).
  It rotates about the main gear with the pitch rate still growing and the tail meets the runway near 0.205 rad; at
  the full throw no release saves it. At 0.40 the key can be held from 180 to 230 KIAS until the wheels leave the
  ground (most pitch on the ground 0.18 rad; lift-off at 235 to 275 KIAS).
- **Rotating with a thumb**: the same pull as the key's, from 0.6 of the circle out, while the wheels roll at take-off power
  (`test/sr71-touch-takeoff.test.mjs`: 235 kt from 180, 254 from 210, as the key). The thumb had 0.64 of it, the Cessna's flare, and
  lifted off at 293. The briefing says to pull at 180 kt, where the airplane's own pilots did; they lifted off at 210.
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
  (rho V)^0.6 where V includes the propeller's slipstream; oil quantity, a leak and pressure (25 psi at a hot
  idle, and a warm engine cranks on the oil its bearings hold); liquid fuel on the intake's walls (the primer's strokes,
  a cold engine's unvaporised fuel, a flooded engine), vaporised as the walls warm; plug fouling from rich idling; detonation and damage; the carburettor's coldest surface from the fuel's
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
- The Flight sheet shows the METAR, TAF, density altitude and cumulus base under Weather.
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
the baked FAA data's). Each unit is a modelled box on three frangible legs (AC 150/5345-28H 3.2.2 and
3.2.3.1: at most 40 in high, International Orange), lit by the scene and in the shadow cascades. Photometry is that
AC's: aimed 2 deg 30', 2 deg 50', 3 deg 10', 3 deg 30' for a 3 degree path; white above the unit's angle and red
below, the change taking 3' of arc at the beam's centre and 5' at its edges (3.2.1); 15,000 cd red and 30,000 cd
white at the centre falling along Figure 3-1's isocandela contours (`gfx/photometry.js papiIntensity`; white over red
is the figure's minimum of 2); all of it by day, 5 per cent at night (3.3.6, 3.3.8). It is drawn as every other point
light (`web/lab/hero/lights.js`), so red stays red over sunlit grass and a light is exposed for the retina it lights.
The four units are four lights at 1 NM, merging pairs at 2 NM and one bar at 4 NM. Runway
edge, approach and REIL lights are off by day in clear weather (JO 7110.65 3-4-10) unless the Menu's "Runway lights
by day" asks for them (kept on the device; `renderer.runwayLightsByDay`); the PAPI is always on.

**Cost.** One 2D canvas over the scene, backed at up to 3x. Faces are rendered once per size and palette; each frame the model
runs and only the elements whose value changed are cleared and redrawn.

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

- **World:** flight in four regions (Westchester, Beale, Cleveland and Jackson Hole: `web/world/regions.json`, mode `flight`);
  New York City and the CONUS layer cannot be flown from or watched (see "Regions"). NAD83 is treated as WGS84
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
- **Renderer:** clouds are procedural. A solar eclipse is not drawn in flight. `web/lab/hero/README.md` lists the renderer's own open findings.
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
  - Bridges are not modelled: 3DEP is bare earth, so a road is draped on the valley or the water under its bridge.
  - A divided highway is two TIGER lines, one per carriageway. Ramps (S1630) and local streets (S1400) are not drawn.
  - Water levels are the DEM's, not a gauge's; no tides.
  - Land cover is 30 m NLCD resampled to the 1" nodes; the season is a simple model of the date applied to a summer photo.
  - The water's waves and glint assume a CHOSEN 2 m/s breeze; they do not follow the scenario's wind, which the
    flight model does fly in. Night lights are illustrative; there are no car lights.
  - MRLC's WCS 2.0 time subsetting failed with a server error; the bake asks WCS 1.0.0 for the 2025 coverage with `time=`.
