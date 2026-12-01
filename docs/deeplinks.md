# Scene URLs

A scene is a URL. The query string is the whole scene: the mode, the place or the lat/lon/height, the time, the camera, the vehicle and its start, and the time rate. The page reads it with one parser (`web/scene.js`) and writes it back with `history.replaceState` when the view, the clock or the start changes. Copy link (in the flight menu, the sky menu, and the orbit bar) copies that URL.

The same module answers `POST /mcp`. An illegal combination is an error with a code and a sentence, on the page and from the tool. It is not dropped.

The launcher is the empty query. A query that is only a tool flag (`quality`, `count`, `fps`, `report`, `bench`, and the rest listed as `TOOL_KEYS` in `web/scene.js`) opens Airplane mode, which is what those URLs always did.

## What a query may say

| Key | Meaning |
|---|---|
| `mode` | `flight`, `observe` (alias `observer`), `orbit`. Absent with `place` or `preset`: observe. Absent with `vehicle`, `start` or `view`: flight. |
| `place` | `hpn`, `nyc`, `kbab`, `bkl`, `conus`. From `web/world/regions.json`. |
| `preset` | A named sky scene in that file. |
| `vehicle` | `c172` (default), `sr71`. Flight only. |
| `start` | `runway` (default), `final`. Flight only. |
| `view` | `cockpit`, `chase`, `eye`. Flight only. Absent: the layout's own default. |
| `lat`, `lon` | Degrees. A pair. The smallest region that contains the point and supports the mode. |
| `h` | Metres, −500 to 100000. |
| `ref` | `ellipsoid` (default), `ground`, `msl`. |
| `bearing`, `el`, `fov` | Sky look, degrees. Defaults 0, 0, 60. |
| `vis` | Visibility, kilometres. |
| `t` | UTC `YYYY-MM-DDTHH:MM:SSZ`. Inside the usable ephemeris window. |
| `rate` | Sky clock, sim-seconds per real second. `live=1` follows the wall clock and cannot carry `t`. |
| `setup` | Orbit: `leo` (default) or `hohmann`. |
| `alt`, `spd`, `fpa`, `prop`, `warp` | Orbit: metres, m/s, flight-path angle, propellant kg, steps of 1 s per frame. |

Anything else is `unknown-parameter`, except the tool flags, which ride along and do not choose a mode by themselves.

## The bake, not the parser

Coverage comes from the files the bake writes.

- Ephemeris window: `ephemeris.covers` in each `world.json`. The usable window is one day inside each end, the same rule as `web/sky.js`. Today that is **2024-02-29T00:00:00Z to 2028-01-05T00:00:00Z** (`covers` 2024-02-28 to 2028-01-06, DE440 blocks 5412–5455, file `web/world/de440-b5412-n44-71ac1656df5f.bin`). A wider window is a new byte range in `bake/bake.py`, not a change here.
- Regions: `web/world/regions.json`. `hpn`, `kbab` and `bkl` can be flown and watched. `nyc` and `conus` are watch only. `conus` is 24°N–50°N, 125°W–66°W. `bkl` is Burke Lakefront, a 0.25° tile on the 8 Apr 2024 path of totality.

A time outside the usable window is `outside-ephemeris`. A point in no region is `outside-coverage`. A flight in a watch-only region is `flight-not-baked`.

## Watch the total solar eclipse from Ohio

8 April 2024, Cleveland (41.4993°N, 81.6944°W). Totality is inside the widened ephemeris: the discs meet with the Sun about 49° up, around 19:14–19:16Z. This URL starts two minutes earlier, aimed at the Sun, and runs the clock at 20× so the covering happens in front of you.

```
?mode=observe&place=conus&lat=41.4993&lon=-81.6944&h=200&bearing=222&el=48.5&fov=2&t=2024-04-08T19:12:00Z&rate=20
```

`conus` covers Ohio, so the ground is the continental base.

What the picture does. The Moon's disc is drawn in front of the Sun, so the silhouette is the geometric occultation, and during the eclipse that disc is black. Direct sun and the sky's irradiance are scaled by the fraction of the solar disc the Moon leaves uncovered (`web/gfx/light.js`, areas, no limb darkening). The photosphere that is still showing keeps its surface brightness. Past about 97 percent coverage the sky drops to deep twilight: blue-black overhead, an orange horizon all the way around (`web/gfx/eclipse.js`). The exposure is capped there, so the meter does not lift that twilight back up to a blue day. At totality the corona is a steep inner glow plus an outer fall between r^−2.5 and r^−3, with many date-seeded rays rather than a few wide lobes, and the chromosphere and prominences are thin pink beads at the limb near second and third contact. Baily's beads and the diamond ring come from the lunar limb's relief against the photosphere. Venus and Jupiter are drawn when the coverage is that deep. The same Moon parallax darkens the ground, the clouds and the haze, and the shadow's edge is spread over a few tens of kilometres. From altitude the dark spot is on the terrain.

## Fly a C172 through it

Burke Lakefront (`bkl`) is on the path. This URL spawns a C172 airborne over Cleveland at mid-totality, in the cockpit, heading down runway 24R. `h` is metres above the ellipsoid; the field is about 180 m, so 3000 m is about 9,800 ft, inside the 172's ceiling. Above pattern altitude the spawn is a cruise (120 kt true, about 70 percent power), not the 70 kt final.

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

## MCP

`POST /mcp` on the Worker. Streamable HTTP: a JSON body, and `text/event-stream` when the `Accept` header asks for it, otherwise one JSON response. No `Mcp-Session-Id`, no secrets, no stored state. `GET` is 405. The only cache is the public DE440 file, which does not depend on the caller.

| Tool | What it does |
|---|---|
| `build_url` | A scene object in, the canonical URL out, or the parser's error. |
| `describe_url` | A URL in, the scene and one sentence out, or the error. |
| `list_places` | Regions, presets, vehicles, modes, and the ephemeris window. |
| `find_event` | Next solar eclipse with the Sun up at a lat/lon inside a region. The answer includes a sky URL, and a flight URL when the point is in a flyable region. A point outside every region is the coverage error. |

`build_url` for the Ohio watch is the object `{ "kind": "observe", "place": "conus", "lat": 41.4993, "lon": -81.6944, "h": 200, "bearing": 222, "el": 48.5, "fov": 2, "time": "2024-04-08T19:12:00Z", "rate": 20 }`.
