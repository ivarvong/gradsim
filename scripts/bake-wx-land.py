"""Bake web/wx/land.js: NLCD (MRLC Annual NLCD Collection 1, Land Cover, product year 2024; US Government work, public
domain) reduced to the core's seven land classes on a 0.1 degree grid over the conterminous US, by the majority of
about 2.3 km samples in each cell, run-length coded.

Input: python3 -I scripts/bake-wx-land.py conus.tif web/wx/land.js, conus.tif from
  https://www.mrlc.gov/geoserver/ows?service=WCS&version=1.0.0&request=GetCoverage
    &coverage=mrlc_Land-Cover-Native_conus_year_data:Land-Cover-Native_conus_year_data&crs=EPSG:4326
    &bbox=-125,24,-66,50&width=2950&height=1300&format=GeoTIFF&time=2024-01-01T00:00:00.000Z
(3.9 MB; GeoServer answers with the whole coverage at that size whatever the bbox, so each pixel is placed by the
file's own ModelTransformationTag.)"""
import sys, base64
import numpy as np
from PIL import Image

src, out = sys.argv[1], sys.argv[2]
im = Image.open(src)
a = np.array(im)
t = im.tag_v2[34264]                          # ModelTransformationTag, pixel-is-area (corner origin)
sx, x0, sy, y0 = t[0], t[3], t[5], t[7]
# The core's classes (core/src/atmos/surface.rs Land, wx land); 7 = no data.
NAMES = ["grass", "crop", "forest", "urban", "water", "desert", "snow"]
MAP = {11: 4, 12: 6, 21: 0, 22: 3, 23: 3, 24: 3, 31: 5, 41: 2, 42: 2, 43: 2, 52: 5, 71: 0, 81: 0, 82: 1, 90: 2, 95: 0}
lut = np.full(256, 7, np.uint8)
for k, v in MAP.items():
    lut[k] = v
c = lut[a]
SOUTH, WEST, STEP, rows, cols = 24.0, -125.0, 0.1, 260, 590
rr, cc = np.indices(a.shape)
lat = y0 + (rr + 0.5) * sy
lon = x0 + (cc + 0.5) * sx
gi = np.floor((lat - SOUTH) / STEP).astype(int)
gj = np.floor((lon - WEST) / STEP).astype(int)
ok = (gi >= 0) & (gi < rows) & (gj >= 0) & (gj < cols)
counts = np.bincount((gi[ok] * cols + gj[ok]) * 8 + c[ok], minlength=rows * cols * 8).reshape(rows * cols, 8)
land, total = counts[:, :7], counts.sum(1)
g = np.where((land.sum(1) * 2 >= total) & (total > 0), land.argmax(1), 7).astype(np.uint8).reshape(rows, cols)  # row 0 south
print("samples per cell, median", int(np.median(total[total > 0])))
flat = g.ravel()
runs = bytearray()
i = 0
while i < flat.size:
    j = i
    while j < flat.size and flat[j] == flat[i] and j - i < 32:
        j += 1
    runs.append(int(flat[i]) | (j - i - 1) << 3)
    i = j
b64 = base64.b64encode(bytes(runs)).decode()
hist = {NAMES[k] if k < 7 else "none": int((g == k).sum()) for k in range(8)}
print(len(runs), "bytes of runs,", len(b64), "base64;", hist)
with open(out, "w") as f:
    f.write(f"""// Land cover for the weather (the sun's heating, thermals): the core's seven classes (core/src/atmos/surface.rs, `wx land`)
// on a 0.1 degree grid over the conterminous US, 24-50 N, 125-66 W.
// Source: MRLC Annual NLCD Collection 1, Land Cover, product year 2024 (US Government work, public domain), WCS
// GetCoverage at about 2.3 km, reduced to each 0.1 degree cell's majority class. Made by scripts/bake-wx-land.py.
// NLCD to class: 11 water; 12 snow; 21, 71, 81, 95 grass; 22-24 urban; 31, 52 desert (barren, shrub); 41-43, 90 forest;
// 82 crop. A cell with under half its samples classified (sea, Canada, Mexico) has no class.
// Cells by class: {hist}.
export const LAND_NAMES = {NAMES!r};
const SOUTH = {SOUTH}, WEST = {WEST}, STEP = {STEP}, ROWS = {rows}, COLS = {cols};
// Run-length coded, row 0 south: each byte is class (bits 0-2, 7 = none) and run length - 1 (bits 3-7).
const RUNS = "{b64}";
let grid = null;
function decode() {{
  const bin = typeof atob === "function" ? atob(RUNS) : Buffer.from(RUNS, "base64").toString("binary");
  const g = new Uint8Array(ROWS * COLS);
  let k = 0;
  for (let i = 0; i < bin.length; i++) {{
    const b = bin.charCodeAt(i), n = (b >> 3) + 1;
    g.fill(b & 7, k, k + n);
    k += n;
  }}
  if (k !== ROWS * COLS) throw new Error("land.js: the grid decodes to " + k + " cells, not " + ROWS * COLS);
  return g;
}}
/** The land class (a `wx land` name) at latitude and longitude in degrees, or null outside the grid or where it has none. */
export function landAt(lat, lon) {{
  const r = Math.floor((lat - SOUTH) / STEP), c = Math.floor((lon - WEST) / STEP);
  if (!(r >= 0 && r < ROWS && c >= 0 && c < COLS)) return null;
  grid ??= decode();
  const v = grid[r * COLS + c];
  return v < 7 ? LAND_NAMES[v] : null;
}}
""")
