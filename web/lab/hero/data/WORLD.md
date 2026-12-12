# Hero world data (`world.js`)

`loadHeroWorld(base, opts)` returns the baked products of `web/world/` as CPU arrays in frame W (`frame.js`).
Metres per degree at the origin: 111,055.2 north, 84,050.0 east. Region bounds: 40.95..41.20 N, 73.85..73.60 W
= 21,012 m east-west by 27,764 m north-south; W x -11,971.6..9,040.9, z 12,988.2 (south) .. -14,775.6 (north).

Raster convention everywhere: row 0 = south, `index = row * cols + col`, `(x0, z0)` = W position of the centre of
sample (0, 0), sample (i, j) at `x0 + j dx`, `z0 + i dz` with `dz < 0`. Heights are metres above the WGS-84 ellipsoid.
MSL = ellipsoidal - geoid, and the geoid here is about -30.7 m, so MSL = h + 30.7.

Checked with node (PIL as the decoder) on 2026-12-12: see "Verification" at the end.

## Products

| Product | Grid | True ground resolution (E-W x N-S) | Source | Coverage |
|---|---|---|---|---|
| `terrain` | 901 x 901 nodes | 23.35 x 30.85 m (1 arc-second) | USGS 3DEP 1/3" (about 10 m), NAVD88 + GEOID18 -> ellipsoidal, u16 at 0.1 m | whole region |
| `fine` | 2305 x 2305 nodes | 1.946 x 2.571 m (1/12 of a node) | USGS 3DEP 1 m lidar DEM (NY_FEMAR2_Central_2018, flown 2019; CT_Statewide_C16, 2016), box-averaged | terrain nodes i 325..517, j 415..607: 4.48 x 5.92 km about the airport |
| `landcover` | 901 x 901 nodes | data is 30 m; nearest 30 m cell at each node | MRLC Annual NLCD Collection 1.2, year 2025 | whole region |
| `canopy` | 1850 rows x 1399 cols, cells | 15.02 x 15.01 m | USGS 3DEP lidar point clouds (bake/wide.py) | whole region; 94.8 % of cells have lidar, the rest read 0 |
| `water` | 4096 x 4096 mask | 5.13 x 6.78 m a pixel; the polygons are simplified to 4 m | USGS NHD high resolution (waterbodies, areas) | whole region, bodies of 2 ha and over |
| `imagery` | 9 levels of 240 px tiles | L0 87.6 x 115.7 m ... L4 5.47 x 7.23, L5 2.74 x 3.62, L6 1.37 x 1.81, L7 0.68 x 0.90, L8 0.34 x 0.45 m | USDA NAIP: NY 2019 (0.6 m), CT 2023 (0.3 m) | L0-4 whole region; L5-8 near the airport (below) |
| `far.heights` | 257 x 257 nodes at 1,250 m | native posts 1,847 x 2,440 m (quadtree level 7: 180/128 degrees over 64 cells) | NOAA ETOPO 2022 (30"), water flattened, + EGM2008 | 320 km square centred on HPN |
| `far.color` | same grid | native pixels 3,940 x 5,206 m (level 4: 11.25 degrees over 240 px) | NASA Blue Marble Next Generation 2004, month `opts.month` | same |

The far grid is finer than its data: it is a bilinear resample, there is no detail in it below the native figures.
Blue Marble's source is 500 m, but the published copy in `web/world/conus/` stops at level 4 for colour and level 7 for
relief (the manifest's `host_depth` is the same), so 3.9 x 5.2 km is all there is. Expect a blurred ground beyond the
region; the flight page hides it with illustrative noise (layers/globe.js), which is not data.

## Per product

**terrain** `{ rows, cols, heights: Float32Array, x0, z0, dx, dz, geoid, geoidAt(x, z) }`. `geoid` is the mean GEOID18
height (-30.74 m; it varies -31.17..-30.22 over the region; `geoidAt` is exact). This is the physics surface. The
DEM is hydro-flattened: lake nodes sit at the water's level, there is no bathymetry. Runway 16's threshold is at
102.98 m ellipsoidal (438.4 ft MSL), not 120 m.

**fine** `{ rows, cols, residual: Float32Array (m), perNode: 12, nodes: {i0, i1, j0, j1}, x0, z0, dx, dz }`. Add
`residual` to the BILINEAR interpolation of `terrain.heights` (not to any other interpolant: the residual was computed
against bilinear). Its corner samples coincide with terrain nodes (checked to 1e-10 m). 0.1 m steps, lossy WebP q95:
encoding error 0.083 m rms, 0.74 m max (manifest); range here -8.5..+10.3 m, std 0.70 m. It is a drawing product: the
flight page weights it to ZERO on every cell the wheels can reach (runways, taxiways: the physics surface is drawn
there), on water and lowered banks, and within 4 nodes of the region's edge, ramping to 1 over 3 nodes
(gfx/cdlod.js `residualWeight`). I return the raw residual with no weight. If the aircraft sits on physics heights,
either zero the residual under the pavement or the wheels will float or sink by up to about 0.5 m (residual at the
runway 11 threshold: +0.53 m; at 16: +0.10 m).

**landcover** `{ rows, cols, classes: Uint8Array, table, names }`. `classes` holds NLCD CODES (11, 21, ... 95), not
indices; `table` is `surroundings.js` `NLCD` (code, name, display albedo CALIBRATED by eye, impervious fraction).
Only 14 of the 16 classes occur (no 12, no 82).

**canopy** `{ rows, cols, cover, height, groundShare, calibration, x0, z0, dx, dz, row0: 'south' }`, cells not nodes
(x0, z0 is the centre of cell (0, 0)).
- `height` Float32Array, metres, whole numbers 0..63: the highest lidar first return above the ground in the cell
  (spikes more than 10 m above the 3 x 3 median cut). It is a canopy TOP height. Returns on building footprints
  are excluded; cells with cover under 0.1 or a top of 3 m or less are 0, as are cells with no lidar.
- `cover` Float32Array 0..1 in steps of 1/7: crown cover fraction of the cell, calibrated (`calibration`).
- `groundShare` Uint8Array 0..3: share of leaf-off returns that reached the ground, a proxy for deciduous against
  evergreen: 0 = under 0.08 (dense, mostly evergreen: 42 % evergreen), 1 = 0.08-0.16, 2 = 0.16-0.24, 3 = more.
  `calibration.evergreen_by_share_level` gives the evergreen fraction per value.
Region means: 76 % of cells over 3 m, mean cover 0.45. The grid overhangs the region's north and east edges by
under one cell.

**water** `{ size, mask: Uint8Array, x0, z0, dx, dz, nodeFeature: Uint16Array (901 x 901), features[], nlcdNodes }`.
- `mask`: 255 = water, antialiased. Each NHD feature's rings filled even-odd in one path (islands are extra rings of
  the same feature), features unioned. 84 features, 138 rings.
- Long Island Sound IS in the region (its south-east corner, 35 km2) and IS in the NHD product, as feature 0
  (`type: 'Estuary'`), with Port Chester Harbor and Milton Harbor (`BayInlet`); `features[k].tidal` marks them. The
  Hudson is west of the region (only 84 stray class-11 nodes in the westmost 40 columns).
- NLCD fallback (`opts.nlcdWater`, default on): class-11 nodes with no NHD-water node within 2 nodes are added as
  smoothed 30 m blobs: 796 nodes, 0.57 km2 against NHD's 51.6 km2 (ponds under NHD's 2 ha floor). The other 744
  class-11 nodes outside NHD hug NHD shorelines and are left out so the vector shoreline stays clean. These blobs have
  no feature and no level: use the terrain height (hydro-flattened where 3DEP knew the pond).
- Levels: `features[k].height` is the surface's ELLIPSOIDAL height (90th percentile of DEM nodes two posts inside
  the shore), `msl` the same above the geoid. Sound -30.8 m (MSL -0.04), Kensico 77.3 (108.1). `nodeFeature[node]`
  is 1 + feature index or 0; `features[k].inside` is a W point inside it.
- How the flight page draws it (surroundings.js `drawnTile`): terrain nodes inside a polygon are pushed down to
  `height - 4 m`, dry nodes within one node of water to `height - 0.5 m`, and a flat water surface is drawn at
  `height`. Do the same, or the 30 m terrain triangles poke through the surface in a staircase along the shore.
- Tested only through the scanline fallback (node has no canvas). The OffscreenCanvas path is the same geometry but
  has not been run.

**imagery** `{ bounds: {x0, z0, x1, z1}, tile: 256, gutter: 8, payload: 240, levels[], url, has, hash, tileBounds,
decodeTile, decodeTileWithGutter, encoding, meanLinearLuminance, albedoScale, ctMatch, pavementCleaned }`.
- Files `imagery-<sha>/<level>-<x>-<y>.webp`, x east, y NORTH from the south-west corner; image row 0 is north.
  `levels[k] = { level, n: 2^k, tx0, ty0, tx1, ty1, count, present: Uint8Array(n*n) [y*n + x], metresPerPixelX/Z }`.
  The bbox is not full at levels 5-8: test `has(level, x, y)`.
- Coverage: L5 within 8 km of the airport (400 tiles), L6 within 3 km and the runway 16 final to 5 km (280), L7
  within 1 km of a runway centreline and the final to 3.5 km (370), L8 within 110 m of the runway centrelines (153).
  L8's 0.34 m is finer than New York's 0.6 m source: it is upsampled there.
- sRGB-encoded 8-bit (the flight page uploads to `SRGB8_ALPHA8`). Lossy WebP q80, no alpha, no ICC profile.
- `ct_match` is BAKED IN, not applied at draw time: nothing in `web/` reads it. Formula, applied by the bake to
  Connecticut pixels only, all levels 4-8 (levels 0-3 are box averages of 4, in linear light):
  `out = srgb(clamp(lin(in) * gain + offset))`, gain (0.902, 0.88566, 1.0275), offset (-0.039058, -0.030695,
  -0.026697). Do not apply it again.
- What the flight page DOES apply at draw time (layers/terrain.js): `albedo = linear(photo) * albedoScale`, with
  `albedoScale = 0.10 / mean_linear_luminance = 0.7655`; then a shadow lift: with `mean` the luminance of an 8x
  coarser footprint, `shade = 1 - smoothstep(0.3, 0.5, lum / mean)`, `a = mix(a, a * 0.5 * mean / lum, shade * 0.35)`;
  then, within 6 km of the region's edge, the seam gain below.
- `decodeTile` returns the 240 x 240 payload. Sampled with clamp-to-edge it shows seams under bilinear and mips;
  use `decodeTileWithGutter` (256 x 256, payload at [8, 248)) if you build an atlas or array. The gutter keeps 3 mips
  clean.
- Registration: the bake measured the photo against runway 16's paint at level 7: -0.55 m lateral, -0.83 m
  along. It is recorded, not corrected; under a metre.

**far** `{ size, heights, color: Uint8ClampedArray RGBA, x0, z0, dx, dz, month, nativeMetres, seam }`.
- `color` RGB is Blue Marble sRGB as published, bilinear in the encoded values. A is the water mask: the tiles'
  alpha is BINARY (255 where the MODIS 250 m mask is over half water), so the 0..255 values here are only my
  resample's blend, about one 4-5 km pixel wide. 28 % of the square is water.
- The colour is dark: mean land value about (42, 44, 19) of 255. The flight page turns it into albedo with
  `a = 2c / (1 + c)` on the linear value (a CHOSEN calibration, not an inversion) and then multiplies by
  `seam.match_rgb` = (2.63, 2.27, 4.13) at the region's edge fading to 1 over 60 km; it splits that as
  sqrt(match) on the far side (fading over `fade_km`) and 1/sqrt(match) on the photo side (fading over `band_km` = 6
  inside the edge). A blue gain of 4.1 says how different the two sources are: expect a visible hand-off whatever you do.
- `heights`: ocean at about -34 m (EGM2008 sea level; the region uses GEOID18 and has the Sound at -30.8 m, a 1-3 m
  step you will not see at 2.4 km posts). At the airport the far relief reads 72-85 m against the tile's 85-103 m:
  draw the region over it, do not blend heights.
- The W map is affine, so at the square's north and south edges true east-west distances differ from W by about 2 %.
- The Blue Marble tiles have alpha = 0 on all land. A 2D canvas premultiplies, so `getImageData` would return black
  land. `decodeRGBA` avoids that by decoding the file's `VP8 ` chunk alone for RGB (`opaqueWebp`) and the original
  for A. The byte surgery is verified against PIL (zero difference); the canvas half has not been run in a browser.

## Suspicious, or worth knowing before lighting it

- **Baked shadows in the imagery.** Trees, buildings and terrain cast photographed shadows. The bake records
  acquisition DATES only: New York 9 and 11 August 2019 (22 images), Connecticut 5-6 July and 1 September 2023 (10
  images). No time of day, so no sun azimuth is recorded. A direction would have to be measured from the photos. The
  two states' shadows need not agree. The flight page's only answer is the shadow lift above.
- **Leaf-on summer** everywhere, two different years across the state line, colour-matched by mean and standard
  deviation only (land within 3 km of the border). A faint line can remain.
- **`pavement_cleaned`**: at levels 5-8 only, parked aircraft, vehicles and the yellow taxiway centrelines were
  inpainted (Telea) off the FAA taxiway and apron polygons; up to 19 % of pavement pixels in a chunk were changed.
  Runways (and 3 m around them) keep their photographed paint. Apron paint stays. Levels 0-4 are not cleaned (at 5 m
  and coarser an aircraft is a pixel or two).
- **Nothing else was removed.** Trees, buildings (with lean, since NAIP is not a true orthophoto), cars on roads and
  their shadows are all in the photo. Drawing 3D trees or buildings on top doubles them with their flat images.
- NAIP values are not reflectances; `albedoScale` only fixes the mean at 0.10.
- Water in the photo is whatever the camera saw (glint, algae, dark): mask it with `water.mask`.
- No file is hash-checked by this loader (the manifests carry SHA-256s; `imagery.hash` returns a tile's first 16 hex).
- The NLCD display albedos, the 2c/(1+c) curve, the 0.10 mean albedo and the shadow-lift constants are choices made
  for the flight page, not measurements.

## Verification (node 24 + PIL, no browser)

- Runway ends against FAA elevations, bilinear on `terrain.heights`, minus `geoidAt`: 11: 395.2 ft (FAA 397.2);
  29: 387.3 (387.7); 16: 438.4 (439.0); 34: 379.1 (379.8).
- Fine residual statistics match the manifest (mean 0.004 against -0.006, std 0.697 against 0.698).
- Water raster area against NHD `area_m2`: Kensico 1.0001, Rye Lake 1.0001, Mianus 1.0003, Byram 1.0000; each
  feature's `inside` point reads 255; the terrain there equals the feature's level within 0.1 m.
- Far mosaic looked at as images: Long Island, the Sound, the Hudson and the Catskills are where they should be.
- NOT run: `createImageBitmap`, `OffscreenCanvas` and `decodeTile` (browser only; the shared-Chrome lock was in force).
