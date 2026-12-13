# The almanac: DE440 over 1550-2650, eclipses, and the night sky in physical units

`web/almanac/` is a self-contained astronomy layer beside the page's sky (`web/sky.js`, which keeps the vendored
`@ephem/core` and its baked 2024-02-29 to 2028-01-05 window; nothing in the page or the Worker's sky changed). Every
number it produces is tested against a published reference in `test/almanac-*.test.mjs`, which `./check.sh` runs; each
comparison prints a row

    VALIDATION | item | published | modelled | tolerance | PASS / MISS / CALIBRATION | source

A MISS is a measured disagreement past the tolerance, declared and kept visible; a CALIBRATION row is a known
convention gap, reported and not asserted. Counts at the head of this branch: 312 rows, 277 PASS, 6 MISS, 29
CALIBRATION.

| Module | What |
|---|---|
| `time.js`, `data/eop.js` | UTC, TAI, TT, TDB, UT1. Leap seconds; USNO finals2000A UT1-UTC and polar motion every 5 days 1973-2027 (predictions after 2026-12-11). Outside that: the civil instant is UT1, Delta T from Espenak & Meeus's polynomials joined to the table, with a stated uncertainty (`deltaTSigma`: 20 s at 1550, 1 s at 1800, 0.1 s at 1900; 0.5 s per year past the table plus 0.8 u^2) |
| `ephemeris.js` | DE440 Chebyshev evaluation; IAU 2006 precession (Fukushima-Williams, frame bias), DE440's IAU 1980 nutation, GMST from the ERA, the equation of the equinoxes with its complementary terms, polar motion; WGS-84; light time, the Sun's light deflection, relativistic aberration; places, horizon coordinates, refraction; the Moon's libration (DE440 mantle angles, PA to ME rotation) and phase |
| `stream.js` | DE440 1550-2650 fetched by date in 130 KB shards, SHA-256 checked, LRU |
| `eclipse.js` | Besselian elements; solar global circumstances, contacts P1-P4, U1-U4, C1-C2, paths (central line, limits), local circumstances; lunar eclipses (Danjon or Chauvenet shadow); the eclipse scan; Saros numbers |
| `catalogue.js` | queries over the baked catalogue: by id, date, kind, type, a point inside a path, a box a path crosses |
| `riseset.js` | rise, set, transits, civil/nautical/astronomical twilight in USNO's conventions |
| `stars.js` | catalogue star to apparent place: space motion, parallax, deflection, aberration, precession-nutation |
| `nightsky.js` | magnitudes to irradiance and lux; colour temperature; planet magnitudes (Mallama & Hilton 2018); the Moon's magnitude and radiance; airglow lines, van Rhijn, S10, the dark-sky total |

## Conventions (stated, because references differ)

- Horizons' apparent RA/Dec are in the IAU 1976/1980 frame of date; ours are IAU 2006. Both are tested: 0.14" from
  Horizons in its frame in 2024-2027, 0.43" across 1550-2650; in ours, 0.25" now and about 2" at the span's ends (the
  precession models part; CALIBRATION).
- Horizons' azimuth and elevation put polar motion in the local sidereal time only (no shift of latitude). Ours rotate
  to the ITRS horizon (1.3" apart, CALIBRATION); in Horizons' convention we agree to 0.11".
- USNO's sidereal time uses IAU 2000A nutation; DE440 carries IAU 1980: GAST differs by 0.45 ms (CALIBRATION).
- GSFC's mu is an ephemeris hour angle (Earth rotation at TT); ours is at UT1. Compared after the Delta T rotation.
- Eclipses: k = 0.2724880 for the penumbra and 0.272281 for the umbra (GSFC); lunar eclipses use Danjon's 1/85
  enlargement (GSFC's canon matches Danjon, not Chauvenet: Chauvenet gives penumbral magnitudes 0.026 too large).
  USNO's local circumstances match a single k = 0.2725076 for C1/C4 and a fitted 0.2724 for C2/C3 (stated as fitted).
- Delta T: every comparison with a reference uses the reference's own Delta T, so rows test geometry, not the clock.
  The catalogue uses the almanac's model; its uncertainty (`deltaTSigma`) is what limits an old eclipse's track in
  longitude: 20 s at 1550 is 8 km of path at the equator; 1 s at 1800 is 0.4 km.
- Saturn's magnitude: Horizons applies the ring term with the geometric mean of the planetocentric sub-Earth and
  sub-Sun latitudes (found by comparison; with the sub-Earth latitude alone the difference reaches 0.13 mag).

## Results by class (largest differences)

- **Positions against JPL Horizons** (`almanac-horizons.test.mjs`, 72 queries kept as URLs; Horizons now runs DE441):
  astrometric RA/Dec 0.01-0.07" for the Sun and planets, 0.21" for the Moon (2024-2027, 7 sites and the geocentre);
  0.000" for every body across 1550-2650 except the Moon, 0.38". Distances to 1 m (Sun to Mars); the outer planets
  differ by their centre-to-barycentre offset (Uranus 980 km, measured inside Horizons itself). Local apparent
  sidereal time 5.9 ms. Moon: illuminated fraction 0.0024%, phase angle 0.0000 deg, sub-observer and sub-solar
  points 0.01".
- **Eclipses against NASA GSFC** (`almanac-eclipse.test.mjs`, `almanac-canon.test.mjs`): greatest eclipse within
  0.83 s for all 28 detailed central eclipses (0.06 s where GSFC used JPL ephemerides, up to 0.8 s where it used
  ELP2000-85), point within 0.96 km, gamma and magnitude 1e-4, central duration 0.21 s, Sun's altitude 0.05 deg.
  Contacts P1-P4/U1-U4/C1-C2 within 1 s of the same solver run on GSFC's published polynomial elements for 24 of 28
  (MISS: SE2033Mar30T 1.11 s, SE2035Mar09A 1.26 s, SE2044Aug23T 1.50 s, SE2050May20H 1.06 s, all ELP-era). Central
  line and limits within 1 km cross-track of GSFC's path tables for 27 of 28 (MISS: SE2044Aug23T, 1.10 and 1.26 km,
  a polar grazing path). Besselian x, y 0.02 km against JPL-era pages, 0.79 km against ELP-era pages.
- **The catalogue against the Five Millennium Canons** (`web/world/eclipses/validation.json`): every one of the
  2,611 solar and 2,650 lunar eclipses in 1550-2650 found, none extra; type, Saros series and lunation number agree
  for all 5,261. Greatest eclipse within 1.35 s (solar) and 3.6 s (lunar) to 2300; up to 5.4 s and 6.0 s by 2650,
  where the canon's ELP-2000/82 drifts from DE440 (CALIBRATION). Gamma within 2e-4, magnitudes within 3e-4.
- **Local circumstances against USNO** (10 site-eclipses 2017-2026): contacts within 1.5 s, magnitude within 0.001,
  durations within 1.5 s.
- **Rise, set, transit, twilight against USNO** (8 sites x 7 dates, 411 events): all within 0.57 min (USNO rounds to
  the minute). Moon phases 2024-2027 (190): 0.69 min. GMST 0.04 ms.
- **Stars against Meeus 21.b/23.a** (theta Persei, J2000.0 to 2028): mean place 0.08", apparent place 0.07".
- **Night sky**: planet magnitudes against Horizons APmag within 0.001 mag (0.019 Uranus; Mars 0.068, its rotation
  term not modelled, CALIBRATION); the Moon 0.010 mag.

## The full span, streamed

`bake/de440_stream.py` cuts JPL's `linux_p1550p2650.440` (102,272,352 bytes) into **785 shards of 16 blocks**
(16 x 32 days = 512 days each): **130,304 bytes** each, the last 97,728; **102,256,064 bytes** in all, plus a
16,288-byte header file. Names are content-addressed (`b05424-n16-a6bb4778fdb2.bin`). The committed manifest
(`web/world/de440/manifest.json`, 61 KB) lists every shard's first block, count and SHA-256; its `base` is `null`,
so nothing is fetched until a host is chosen. `test/almanac-stream.test.mjs` rebuilds the two shards that fall wholly
inside the page's baked window from the bytes the repository already ships and checks them against the manifest.

**Hosting (proposed, not done: no deploy from this branch).** An R2 bucket, e.g. `gradsim-de440`, uploaded once with
the `cf` CLI, served from a custom domain or through the Worker with `cache-control: public, max-age=31536000,
immutable` (the names change when the bytes do); then `base` is set in the manifest. Alternatively the 785 files fit
Workers static assets (each under 25 MiB, 786 files of the 20,000 allowed), which costs nothing per request, at the
price of 102 MB in every asset upload's comparison set.

**R2 cost** (Cloudflare R2 list prices): storage $0.015 per GB-month, so 0.102 GB is $0.0015 a month, inside the
10 GB-month free allowance: **$0**. Reads are Class B operations, $0.36 per million after 10 million free a month;
a visit to a new date reads 1 to 3 shards, so 10 million free reads are 3 to 10 million date changes a month, and
behind a cache most reads never reach R2. Egress is free. No Durable Object, alarm or cron is involved.

## The eclipse catalogue

`bake/almanac/eclipse_catalogue.mjs` (about 2 to 3 minutes from the full file) writes `web/world/eclipses/`:
`index.json` (1.06 MB, 5,261 rows: id, kind, UT date, greatest eclipse TT, Delta T, type, Saros, lunation, gamma,
magnitudes, point, width, duration, contacts), `paths/<century>.json` (12 files, 9.7 MB: central line and both limits
every 2 minutes, 0.001 deg), and `validation.json`. The MCP `find_event` tool searches it (`{id: "SE1919-05-29"}`,
`{kind: "solar", types: "T", over: {south: 36, west: -9.5, north: 43.8, east: 3.3}}` for the next total eclipse over
Spain, a lat/lon inside a path) and returns watch and fly URLs when the page can show the eclipse; otherwise the
reason (outside every baked region, or outside the page's ephemeris window until the stream is hosted).

## Not done

- Lunar-limb profiles from LRO LOLA (the stretch goal): not started. Expected effect from the literature, not measured
  here: contact times move by up to a few seconds and the path limits by up to about 1 km.
- Zodiacal light over the sky (Leinert et al. 1998 Table 16): the journal's and HAL's servers refused automated
  fetches, and the grid is not entered from memory. Airglow, the S10 unit and the dark-sky total are in.
- Mars's L(lambda_e) and L(Ls) magnitude terms; the opposition surge is a stated parametrisation, not fitted.
- The page does not use the stream yet: `scene.js` still rejects instants outside the baked window, by design until
  a host exists.
