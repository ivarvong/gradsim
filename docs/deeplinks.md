# Scene URLs

A scene is a URL. The query string is the starting scene: the mode, the place or the lat/lon/height, the time, the camera, the vehicle and its start, the scenario, the layers, and the time rate. The page reads it with one parser (`web/scene.js`) and writes it back with `history.replaceState` when the view, the clock, the layers or the start changes. Copy link (in the Flight sheet, the sky menu, and the orbit bar) copies that URL.

In Airplane mode the URL can also be an instant of the flight. The query still says the start, and the fragment (`#s=...`) carries the state at that instant. See "An instant of a flight" below.

The same module answers `POST /mcp`. An illegal combination is an error with a code and a sentence, on the page and from the tool. It is not dropped.

The empty query is the Cessna on the default runway. A query that is only a tool flag (`quality`, `count`, `fps`, `report`, `bench`, and the rest listed as `TOOL_KEYS` in `web/scene.js`) opens Airplane mode, which is what those URLs always did.

**Sky links.** `mode=observe` draws New York and every region with an airport (`web/observer-page.js`, on the flight's renderer). A link to anywhere else in the US (`place=conus`) is still part of the contract and is parsed and built as below, but is not drawn: the page says so in words (`web/webgpu.js`) and offers New York or a flight.

## What a query may say

| Key | Meaning |
|---|---|
| `v` | The version of this contract. `1`, and absent means 1. Every URL the page or the tool builds carries it. Another number is `bad-version`. |
| `mode` | `flight`, `observe` (alias `observer`), `orbit`. Absent with `vehicle`, `start`, `view`, `scenario` or `wet`: flight, also when there is a `place` (`?vehicle=sr71&place=kbab` is the SR-71 at Beale). Otherwise absent with `place` or `preset`: observe. |
| `place` | `hpn`, `nyc`, `kbab`, `bkl`, `kjac`, `conus`. From `web/world/regions.json`. |
| `airport` | A field to start at, by the FAA's name or ICAO's (`KDXR`, `44N`): the first end of its longest runway, over the country's ground (docs/country.md). Flight, C172, without `place`, `lat` or a mission. A field whose ground has not been made says so and the usual start opens. |
| `preset` | A named sky scene in that file. |
| `vehicle` | `c172` (default), `sr71`. Flight only. |
| `start` | `runway` (default) or `final`. C172 airport practice also accepts `downwind`, `power180` and `ils` (HPN, KBAB, KJAC). Flight only. |
| `scenario` | `calm` (default), `xwind`, `gusty`, `hot`, `efato`. The Cessna's weather and failures. Flight, C172 only. |
| `wx` | The Cessna's weather: `live` (the latest report at the flight's field), a station (`KHPN`), a station at an hour (`KHPN@2024-07-24T00:00Z`), or a preset: `cavu`, `summer-thermals`, `marine-layer`, `cold-front-gusty`, `inversion-haze`, `microburst`. Flight, C172 only. See "Real weather" below. |
| `wxs` | The weather itself, a fetched record in about 200 characters (`web/wx/blob.js`): the link flies the same air with no fetch. With `wx`, it must be that station's and hour's. |
| `wet` | Runway wetness, 0 to 1. Flight only. |
| `view` | `cockpit`, `chase`, `tower`, `eye`. Flight only. Absent: the cockpit, on every screen. |
| `hide`, `show` | Scene layers switched against the mode's defaults, by id, comma-separated (`hide=clouds,objects`). Flight and observe use `LAYERS` in `web/scene.js`. Flight accepts any subset of `show=energy,pattern,approach,ils`. These training layers are off by default for both the screen and dual pilot feed. A layer the place does not have is named in a message and the rest of the link opens. |
| `lat`, `lon` | Degrees. A pair. The smallest region that contains the point and supports the mode. |
| `h` | Metres, −500 to 100000. |
| `ref` | `ellipsoid` (default), `ground`, `msl`. |
| `bearing`, `el`, `fov` | Sky look, degrees. Defaults 0, 0, 60. |
| `vis` | Visibility, kilometres. |
| `t` | UTC `YYYY-MM-DDTHH:MM:SSZ`. Inside the usable ephemeris window. |
| `rate` | Sky clock, sim-seconds per real second. `live=1` follows the wall clock and cannot carry `t`. |
| `paused` | `1`: the sky clock is held at `t`. Observe only. Not with `live=1`. |
| `setup` | Orbit: `leo` (default) or `hohmann`. |
| `alt`, `spd`, `fpa`, `prop`, `warp` | Orbit: metres, m/s, flight-path angle, propellant kg, steps of 1 s per frame. |

Anything else is `unknown-parameter`, except the tool flags, which ride along and do not choose a mode by themselves. The graphics tier (`quality`) is a tool flag: it belongs to the device, so the page does not write it into a link unless the link came with it.

A flight URL the page writes always carries `t`, the light at tick zero. A link without it would show its reader their own wall clock.

In the sky, Copy link writes the instant on the clock and `paused=1` when the clock is held. A clock that is not live starts counting when the first frame is drawn, so the seconds the shaders take to compile are not seconds of the scene.

## An instant of a flight

```
?mode=flight&start=final&scenario=gusty&view=chase&t=2026-11-25T17:00:00Z&v=1#s=R1MB...
```

The page writes this on pause, on Copy link (the Flight sheet, or the `O` key), when the tab is hidden and when the page is left. It does not write it per frame; flying on, an address of an earlier instant goes back to the start's (the device has the flight: docs/country.md, "Coming back"). Opening it restores the flight paused at that tick, with the same panel (gyros and compass), camera and light. Unpausing continues the same deterministic flight: the test `test/state-url.test.mjs` sends a C172 and an SR-71 instant through a URL into a fresh WebAssembly instance and gets the fingerprint of the uninterrupted flight.

The fragment never reaches a server. The Worker stores nothing.

While it fits (2,000 characters), the link also carries the flight's log (`&l=`), so that its reader can replay it from the start. A longer flight's log
stays on the device that flew it (`web/flight-history.js`): opened there, the link is the whole flight again; elsewhere it goes on from the instant without its history.

What is in `s` (`web/state-url.js`), base64url:

- `GS`, envelope version 1, flags (paused, camera pinned, tower eye), the view.
- The page's own state: the light at tick zero (ms), the camera's yaw, pitch, distance and height, the tower eye, the panel's instrument state, the SR-71 page's stability-augmentation memory.
- The core's saved state (`core/src/fork.rs`, format 3; a format 2 link is another build's, flown from the archive or adopted by its motion), with its all-zero 64-bit words dropped under a bitmap. Its head names the vehicle, the tick rate, the scenario, the start point, the core build and the terrain.
- A 32-bit FNV-1a checksum.

Lengths, whole URL on `https://gradsim.com/`: a C172 on a gusty final about 1,250 characters, an SR-71 at Mach 3 724. The bitmap saves about a third and needs no library. Nothing else is compressed.

Since saved-state format 4 (branch `systems`: the engine's slow state, the panel, the electrical and fuel systems) a Cessna state is 205 words, so a state with every word non-zero would no longer fit 2,000 characters (it would be about 2,300). The systems are stored so that a normal flight leaves most of their words zero (the panel as offsets from its running positions, two items a word; the tank outlets as closed flags), and the test now asserts a real gusty state with every word it uses made incompressible, with every query key: 1,120 characters. With the flight instruments, brakes and autopilot (226 words; the gyros' tilt, the turn coordinator, the ball and the compass card are the few non-zero in flight) 1,156 characters. With the radios (format 5, 235 words) 1,157. OPEN DECISION: keep this weaker guarantee, or add compression (`CompressionStream("deflate-raw")` is asynchronous, which this module has avoided).

A state is restored only where it is exactly true:

| Code | When |
|---|---|
| `bad-state` | The fragment is cut, altered, or not a state. |
| `state-version` | A later envelope or saved-state format. |
| `state-without-flight` | `#s=` on a sky or orbit URL. |
| `state-vehicle`, `state-scenario` | The query names another vehicle or scenario than the state. |
| `state-rejected` | The core itself refused the state. |

In each of these the page opens the query's starting scene and shows the sentence.

### A link outlives the core that saved it

The build in a state is the hash of the `sim.wasm` bytes, the same `core` the flight log prints, and a state continues bit for bit only on that build. So every build is kept: `web/cores/<build>.wasm` (`web/core-archive.js`, `scripts/archive-core.mjs`). The page reads the build from the link and chooses its core:

| The link's build | What flies | What the reader sees |
|---|---|---|
| The current one | The current core. Exact. | "Paused at the linked instant". |
| Another, in the archive, with an ABI the page still drives | That archived build. Exact, bit for bit. | The same, and a quiet note: "Flying on core `<build>`" with **Continue on the current core**. |
| Another, not in the archive, or with an ABI the page no longer drives, or whose archived bytes do not hash to its name | The current core, started from the state's motion. Approximate. | A sentence that says which, and that it is approximate. |

"Started from the state's motion" is `sim_state_adopt`: position, velocity, attitude, body rates and the tick are the saved ones, bit for bit, and the held controls go back on the levers. Engine, systems, fuel, gusts and failures start fresh, as an airborne spawn has them. The same happens, with its own sentence, for a state from another terrain, scenario text or start point, and when the fragment says `&core=current` (what the Continue button adds). Only a state for another vehicle, or a damaged one, falls back to the starting scene.

The ABI the page drives is `CORE_ABI` in `web/core-archive.js`: a version, the export set a flight with a state calls, and the snapshot schema range (7 today). Raise the version when the page starts to need something an older core lacks. Cores archived before that then become motion-only for the new page, and nothing else changes.

A state the saved-state format of which the page cannot read (`state-version`) has no motion the page can find either. Format 2 and later keep the motion in the thirteen words after the head, and `sim_state_adopt` must keep reading older formats when the format moves.

The autopilot among the programs is in the link (the SR-71's; in the Cessna a program called autopilot or the heading hold, `programs/autopilot.rs`, which was the Cessna's autopilot until January 2027 and comes aboard for a link that has it on; the airplane's own is in the panel's state): whether it is engaged and its heading and pitch targets (three numbers after the vehicle's own in the page state; a link from before has none and opens with it off). The camera's look direction is in the link as yaw and pitch, which is also where a gyro look-around ends up; the gyro itself is the reader's device and is not switched on for them.

### How the flight got there (`&l=`)

When it fits, the link also carries the action log since the spawn, after the state: `#s=<state>&l=<log>`. It is the flight log's rows (one per change of the held controls) as deltas: ticks since the previous row, a mask of the controls that changed, and each change as a varint. A page that restores such a link exactly keeps Replay and Log: Replay starts again at the spawn and must end on the instant's fingerprint. Without the log (it did not fit, or it is damaged, or the restore was approximate) Replay and Log are off until Reset, as before.

"Fits" means the whole URL stays under 2,000 characters. Beside a C172 state that leaves about 1,050 characters, 790 bytes (`test/state-url.test.mjs` measures it):

| Flying | Rows a second | Flight that fits |
|---|---|---|
| Hands off, or the autopilot holding | none | any length |
| An input every half second | 2 | about 43 s |
| The gate's recorded circuit | 30 | about 4 s |
| Continuous stick and rudder | 60 | about 2 s |

So a link replays a short or a quiet flight, and a long hand-flown one is an instant without its history. The SR-71 has more room (its state is 420 characters shorter).

Not in a state link: the graphics tier, and the autopilot's own timing (it is asked again on the first frame).

## Real weather

```
?mode=flight&wx=KHPN@2024-07-24T00:00Z
?mode=flight&wx=KHPN@2024-07-24T00:00Z&wxs=AQ...      the same flight, its weather in the link
?mode=flight&wx=summer-thermals&scenario=efato
?mode=flight&wx=live
```

`wx` names the weather; `wxs` is the weather. A station or `live` is resolved by the Worker's `GET /wx?station=KHPN&time=2024-07-24T00:00Z` (or `time=live`), which answers the record (`blob`, which the page writes into the URL as `wxs`), the scenario lines, the cloud state, the haze, the windsock wind and the briefing, with the raw METAR and TAF and every source's URL and licence. A preset is synthetic (`web/wx/presets.js`): a textbook sounding at the flight's field, not an observation, and needs no fetch.

Without `t`, the light is the weather's own hour (a preset's hour for a preset); with `t`, `t` is the light and `wx` the air. `live` keeps the page's clock.

The record becomes the core's scenario through one mapping (`web/wx/map.js`, whose header is the table of what drives what): `wx station`, `wx level` lines from the profile, `wx gust`, `wx turbulence`, `wx thermals`, `wx land`, `wx sky`, `wx microburst`, `wx time`, with fixed decimals, so the same record is the same scenario text byte for byte, and a saved state's scenario hash checks it. A scenario preset beside `wx` keeps its other lines (load, fuel, engine, runway, fail, carb icing) and drops its weather lines (`day`, `wind`, `gusts`, `turbulence`): `efato` keeps its failure. A preset that is only weather (`xwind`, `gusty`, `hot`) with `wx` is `illegal-combination`.

| Code | When |
|---|---|
| `bad-parameter` | `wx` is none of the forms, or its hour is not a real one. |
| `illegal-combination` | `wx`/`wxs` with the SR-71, outside flight mode, beside a weather-only scenario, `wx=live` or a preset beside `wxs`. |
| `wx-mismatch` | `wx` names another station, or an hour more than 90 minutes from the record's. |
| `bad-wx`, `wx-version` | `wxs` is cut, altered (an 8-bit checksum), or a later format. |
| `outside-ephemeris` | No `t`, and the weather's hour is outside the ephemeris window. |

Where `/wx` gets the air (worker/wx.js): METAR and TAF from the NOAA Aviation Weather Center for the last 29 days and the Iowa Environmental Mesonet archive before that; levels aloft from the GFS 0.25° (NOMADS grib filter, 1000 to 500 hPa) while NOMADS keeps the run (about 10 days), otherwise the nearest radiosonde's 00Z or 12Z launch (IEM). Three upstream requests per Worker miss, four when GFS fails over to the radiosonde. Workers Cache uses the response's `Cache-Control`: live (and an hour less than 3 h old) for 10 minutes at the edge (`s-maxage=600`, `max-age=60` in the browser); an hour 3 h or more past for 30 days, immutable. All of it is US Government or IEM public-domain data.

## The bake, not the parser

Coverage comes from the files the bake writes.

- Ephemeris window: `ephemeris.covers` in each `world.json`. The usable window is one day inside each end, the same rule as `web/sky.js`. Today that is **2024-02-29T00:00:00Z to 2028-01-05T00:00:00Z** (`covers` 2024-02-28 to 2028-01-06, DE440 blocks 5412–5455, file `web/world/de440-b5412-n44-71ac1656df5f.bin`). A wider window is a new byte range in `bake/bake.py`, not a change here.
- Regions: `web/world/regions.json`. `hpn`, `kbab`, `bkl` and `kjac` can be flown and watched. `nyc` and `conus` are watch only. `conus` is 24°N–50°N, 125°W–66°W. `bkl` is Burke Lakefront, a 0.25° tile on the 8 Apr 2024 path of totality.

A time outside the usable window is `outside-ephemeris`. A point in no region is `outside-coverage`. A flight in a watch-only region is `flight-not-baked`.

## Watch the total solar eclipse from Ohio

8 April 2024, Cleveland (41.4993°N, 81.6944°W). Totality is inside the widened ephemeris: the discs meet with the Sun about 49° up, around 19:14–19:16Z. This URL starts two minutes earlier, aimed at the Sun, and runs the clock at 20× so the covering happens in front of you.

```
?mode=observe&place=conus&lat=41.4993&lon=-81.6944&h=200&bearing=222&el=48.5&fov=2&t=2024-04-08T19:12:00Z&rate=20
```

`conus` covers Ohio, so the ground is the continental base.

What the picture does. The Moon's disc is drawn in front of the Sun, so the silhouette is the geometric occultation, and during the eclipse that disc is black. Direct sun and the sky's irradiance are scaled by the fraction of the solar disc the Moon leaves uncovered (`web/gfx/light.js`, areas, no limb darkening). The photosphere that is still showing keeps its surface brightness. Past about 97 percent coverage the sky drops to deep twilight: blue-black overhead, an orange horizon all the way around (`web/gfx/eclipse.js`). The exposure is capped there, so the meter does not lift that twilight back up to a blue day. At totality the corona is a steep inner glow plus an outer fall between r^−2.5 and r^−3, with many date-seeded rays rather than a few wide lobes, and the chromosphere and prominences are thin pink beads at the limb near second and third contact. Baily's beads and the diamond ring come from the lunar limb's relief against the photosphere. Venus and Jupiter are drawn when the coverage is that deep. The same Moon parallax darkens the ground, the clouds and the haze, and the shadow's edge is spread over a few tens of kilometres. From altitude the dark spot is on the terrain.

## Fly a C172 through it

Burke Lakefront (`bkl`) is on the path. This URL spawns a C172 airborne over Cleveland at mid-totality, in the cockpit, heading down runway 24R. `h` is metres above the ellipsoid; the field is about 180 m, so 3000 m is about 9,800 ft, inside the 172's ceiling. Above pattern altitude the spawn is a cruise, not the 70 kt final. The page solves it into trim with the core before the first frame (`web/spawn-trim.js`): full throttle, the elevator trim that holds level flight, and 120 kt true or the fastest speed the engine holds at that height (114 kt here). Hands off, it stays within 100 ft for 30 s (`test/spawn-trim.test.mjs`).

```
?mode=flight&place=bkl&lat=41.4993&lon=-81.6944&h=3000&t=2024-04-08T19:16:00Z&view=cockpit
```

The umbra from above is the SR-71 at its cruise, 75,000 ft (`h` 22860 m), chase view, same instant:

```
?mode=flight&vehicle=sr71&place=bkl&lat=41.4993&lon=-81.6944&h=22860&t=2024-04-08T19:16:00Z&view=chase
```

`conus` still has no runway. The parser rejects a flight there:

```
?mode=flight&vehicle=c172&place=conus&lat=41.4993&lon=-81.6944&h=1500&t=2024-04-08T19:14:00Z
```

`flight-not-baked`. The message names the flyable regions and points at the sky URL above. `find_event` for a point inside `bkl` returns that flight URL as `fly` next to `watch`. A point that is only inside `conus` has no `fly`.

The light of that afternoon at Westchester is a legal flight. It is a deep partial, not totality, and it is not Ohio:

```
?mode=flight&t=2024-04-08T19:26:00Z
```

At that instant from HPN the separation is 0.057°, the Sun is 43° up, and about 91% of the disc is covered. The same URL with `place=kbab` is Beale under the same clock.

Airplane mode has no `rate`. `t` is the light at tick zero. The Time button moves it by an hour and the URL follows, clamped to the usable window.

## 12 August 2026

The total eclipse over Iceland and Spain (about 17:47Z, 64.15°N, 21.94°W) is inside the ephemeris and outside every region. `conus` stops at 50°N and 66°W. This is `outside-coverage`, and the message says so:

```
?mode=observe&lat=64.1466&lon=-21.9426&t=2026-08-12T17:47:00Z
```

## Orbit

No Earth, no ephemeris, no place. A 400 km circle, or the Hohmann burn the kernel test flies (400 km to 800 km):

```
?mode=orbit
?mode=orbit&setup=hohmann&warp=60
```

`warp` is how many 1-second steps the page takes per frame. Replay repeats the logged burns and checks the fingerprint.

An instant of an orbit is a link too, in the fragment `#o=` (`web/orbit-link.js`). The sandbox is determined by its spawn, which is the query, and the burns since. So the link carries the burn log, run-length (one entry per change of burn, a coast of any length is one), with the tick, the propellant left, the core build and the fingerprint. The page spawns, plays the log, and must arrive on that fingerprint: then it says "Bit-exact" and is paused there with Replay still available. Written on pause, Copy link and tab-away.

```
?mode=orbit&setup=hohmann&warp=60&v=1#o=R08BATG67IYEAAAANzcAAE_Pkc1-JHZAAAAAAAAAAAAAAAAAFAAAABQIyTjb7bRAASA1AAAAAAAAAAAAAAAPAAAAAAAAAABAn0AB9AEAAAAAAAAAAAAAAGqtQNujJgYqrnzurg
```

That is 3 h 55 min of orbit with two burns in 196 characters (with the origin). A link holds 96 burn changes (1,814 characters at the worst); past that the page says the link opens the starting orbit. A link from another core build is played on that build from the archive when it is there. On any core, a log that arrives on another fingerprint is shown as approximate, in words. A damaged fragment is `bad-orbit-state`, a later format `orbit-state-version`, and `#o=` on another mode `orbit-state-without-orbit`; the starting orbit opens.

## MCP

`POST /mcp` on the Worker. Streamable HTTP: a JSON body, and `text/event-stream` when the `Accept` header asks for it, otherwise one JSON response. No `Mcp-Session-Id`, no secrets, no stored state. `GET` is 405. The only cache is the public DE440 file, which does not depend on the caller.

| Tool | What it does |
|---|---|
| `build_url` | A scene object in, the canonical URL out, or the parser's error. `scenario`, `wet`, `hide`, `show`, `paused`; `state` is the text after `#s=` (`orbit` after `#o=`), checked and carried, and refused if it cannot be that scene's. |
| `describe_url` | A URL in, the scene and one sentence out, or the error. With a `#s=` fragment, `scene.state` is what the state says about itself (vehicle, tick, core build, terrain, light) or why it cannot be used. The tool reads the head. It does not fly the state or store it, and only the page decides whether the build and terrain match. |
| `list_places` | Regions, presets, vehicles, scenarios, modes, and the ephemeris window. |
| `find_event` | Next solar eclipse with the Sun up at a lat/lon inside a region. The answer includes a sky URL, and a flight URL when the point is in a flyable region. A point outside every region is the coverage error. |

`build_url` for the Ohio watch is the object `{ "kind": "observe", "place": "conus", "lat": 41.4993, "lon": -81.6944, "h": 200, "bearing": 222, "el": 48.5, "fov": 2, "time": "2024-04-08T19:12:00Z", "rate": 20 }`. The URL comes back with `&v=1`.
