"""Bake what a VFR pilot navigates by around the airport: water, roads and land cover, for the terrain tile's extent.

Inputs (all public domain, U.S. Government works):
  - USGS National Hydrography Dataset (NHD), The National Map's `nhd` ArcGIS MapServer: waterbodies and areas.
  - US Census Bureau TIGER/Line primary and secondary roads (MTFCC S1100, S1200), state files.
  - MRLC Annual NLCD Collection 1.2 land cover (30 m, Albers), through MRLC's GeoServer WCS.
Outputs, in <out>/, content-addressed like the tile:
  - water-<sha12>.simvec.bin     simplified polygons, coordinates quantised to the tile's extent
  - roads-<sha12>.simvec.bin     simplified polylines classified by MTFCC
  - landcover-<sha12>.simgrid.bin  one NLCD class per terrain node, zlib-compressed

Every downloaded file is cached under bake/inputs/ and only ever parsed as data (JSON, GeoTIFF, shapefile).
The pure functions here (simplify, clip, the shapefile reader, encodings) have no network or file access.
"""
import hashlib, io, json, math, os, struct, urllib.parse, urllib.request, zipfile, zlib
import numpy as np

# ---- Encodings shared with web/surroundings.js -----------------------------------------------------

VEC_MAGIC, GRID_MAGIC = b"SIMVEC1\0", b"SIMGRID1"
Q = 65535   # coordinates are u16 fractions of the tile's extent: about 0.3 m east and 0.4 m north here

def quantise(lat, lon, bounds):
    s, w, n, e = bounds
    return (min(Q, max(0, round((lon - w) / (e - w) * Q))), min(Q, max(0, round((lat - s) / (n - s) * Q))))

def encode_vectors(kind, bounds, features, extra=None):
    """`features` is a list of dicts, each with `parts`: lists of (lat, lon). The header is JSON and names
    where each part starts in the shared u16 coordinate array (x, y pairs)."""
    coords, out = [], []
    for f in features:
        parts = []
        for part in f["parts"]:
            parts.append([len(coords) // 2, len(part)])
            for lat, lon in part:
                coords.extend(quantise(lat, lon, bounds))
        meta = {k: v for k, v in f.items() if k != "parts"}
        out.append({**meta, "parts": parts})
    header = json.dumps({"kind": kind, "bounds": dict(zip(("south", "west", "north", "east"), bounds)), "q": Q,
                         "features": out, **(extra or {})}, separators=(",", ":"), sort_keys=True).encode()
    header += b" " * (-len(header) % 4)
    return VEC_MAGIC + struct.pack("<II", len(header), len(coords) // 2) + header + np.array(coords, dtype="<u2").tobytes()

def encode_grid(classes, south, west, step):
    """A row-major u8 grid, row 0 south, one value per terrain node; zlib (RFC 1950) compressed."""
    rows, cols = classes.shape
    body = zlib.compress(np.ascontiguousarray(classes, dtype=np.uint8).tobytes(), 9)
    return GRID_MAGIC + struct.pack("<IIddd", rows, cols, south, west, step) + struct.pack("<I", len(body)) + body

# ---- Plane geometry in local metres ------------------------------------------------------------------

def metric(bounds):
    """Equirectangular metres about the tile centre: (lat, lon) <-> (x east, y north). Over 25 km the scale
    error is under 0.1 per cent, far below the simplification tolerances used with it."""
    s, w, n, e = bounds
    lat0, lon0 = (s + n) / 2, (w + e) / 2
    phi = math.radians(lat0)
    # WGS84 metres per degree at lat0 (meridional and prime-vertical radii of curvature).
    a, e2 = 6378137.0, 6.69437999014e-3
    k = 1 - e2 * math.sin(phi) ** 2
    my, mx = math.radians(1) * a * (1 - e2) / k ** 1.5, math.radians(1) * a * math.cos(phi) / math.sqrt(k)
    to_xy = lambda lat, lon: ((lon - lon0) * mx, (lat - lat0) * my)
    to_ll = lambda x, y: (lat0 + y / my, lon0 + x / mx)
    return to_xy, to_ll

def simplify(points, tolerance, closed=False):
    """Douglas-Peucker on (x, y) points, iterative. A closed ring keeps its two farthest-apart anchors."""
    n = len(points)
    if n < 3:
        return list(points)
    if closed:
        first = 0
        far = max(range(n), key=lambda i: (points[i][0] - points[0][0]) ** 2 + (points[i][1] - points[0][1]) ** 2)
        a = simplify(points[first:far + 1], tolerance)
        b = simplify(points[far:] + [points[0]], tolerance)
        return a[:-1] + b[:-1]
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        (x0, y0), (x1, y1) = points[i], points[j]
        dx, dy = x1 - x0, y1 - y0
        length2 = dx * dx + dy * dy
        best, at = -1.0, -1
        for k in range(i + 1, j):
            px, py = points[k][0] - x0, points[k][1] - y0
            if length2 == 0:
                d = px * px + py * py
            else:
                t = max(0.0, min(1.0, (px * dx + py * dy) / length2))
                ex, ey = px - t * dx, py - t * dy
                d = ex * ex + ey * ey
            if d > best:
                best, at = d, k
        if at >= 0 and best > tolerance * tolerance:
            keep[at] = True
            stack.extend([(i, at), (at, j)])
    return [p for p, k in zip(points, keep) if k]

def ring_area(ring):
    """Signed area (positive anticlockwise) of a closed ring given without its closing point."""
    return 0.5 * sum(ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1] for i in range(len(ring)))

def clip_ring(ring, xmin, ymin, xmax, ymax):
    """Sutherland-Hodgman against a rectangle. A ring that leaves and re-enters comes back as one ring whose
    outside stretches run along the rectangle's edge, which is what a filled polygon clipped to it is."""
    def clip(pts, inside, cross):
        out = []
        for i in range(len(pts)):
            p, q = pts[i - 1], pts[i]
            if inside(q):
                if not inside(p):
                    out.append(cross(p, q))
                out.append(q)
            elif inside(p):
                out.append(cross(p, q))
        return out
    def at_x(x):
        return lambda p, q: (x, p[1] + (q[1] - p[1]) * (x - p[0]) / (q[0] - p[0]))
    def at_y(y):
        return lambda p, q: (p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]), y)
    pts = list(ring)
    for inside, cross in ((lambda p: p[0] >= xmin, at_x(xmin)), (lambda p: p[0] <= xmax, at_x(xmax)),
                          (lambda p: p[1] >= ymin, at_y(ymin)), (lambda p: p[1] <= ymax, at_y(ymax))):
        if not pts:
            break
        pts = clip(pts, inside, cross)
    # Drop repeated points that clipping along an edge leaves behind.
    out = []
    for p in pts:
        if not out or abs(p[0] - out[-1][0]) > 1e-9 or abs(p[1] - out[-1][1]) > 1e-9:
            out.append(p)
    if len(out) > 1 and abs(out[0][0] - out[-1][0]) < 1e-9 and abs(out[0][1] - out[-1][1]) < 1e-9:
        out.pop()
    return out

def clip_polyline(line, xmin, ymin, xmax, ymax):
    """Liang-Barsky per segment; returns the pieces of the line inside the rectangle."""
    pieces, current = [], []
    for (x0, y0), (x1, y1) in zip(line, line[1:]):
        dx, dy = x1 - x0, y1 - y0
        t0, t1, ok = 0.0, 1.0, True
        for p, q in ((-dx, x0 - xmin), (dx, xmax - x0), (-dy, y0 - ymin), (dy, ymax - y0)):
            if p == 0:
                if q < 0:
                    ok = False
                    break
            else:
                r = q / p
                if p < 0:
                    t0 = max(t0, r)
                else:
                    t1 = min(t1, r)
        if not ok or t0 > t1:
            if len(current) > 1:
                pieces.append(current)
            current = []
            continue
        a, b = (x0 + t0 * dx, y0 + t0 * dy), (x0 + t1 * dx, y0 + t1 * dy)
        if not current or current[-1] != a:
            if len(current) > 1:
                pieces.append(current)
            current = [a]
        current.append(b)
        if t1 < 1.0:
            pieces.append(current)
            current = []
    if len(current) > 1:
        pieces.append(current)
    return pieces

def point_in_ring(x, y, ring):
    inside = False
    for i in range(len(ring)):
        (x0, y0), (x1, y1) = ring[i - 1], ring[i]
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
            inside = not inside
    return inside

# ---- ESRI shapefile and dBase readers (TIGER/Line) ---------------------------------------------------

def read_dbf(data):
    count, header_len, record_len = struct.unpack_from("<IHH", data, 4)
    fields, at = [], 32
    while data[at] != 0x0D:
        name = data[at:at + 11].split(b"\0")[0].decode("ascii")
        fields.append((name, data[at + 16]))
        at += 32
    rows = []
    for r in range(count):
        base = header_len + r * record_len
        if data[base] == 0x2A:      # deleted
            rows.append(None)
            continue
        row, off = {}, base + 1
        for name, size in fields:
            row[name] = data[off:off + size].decode("utf-8", "replace").strip()
            off += size
        rows.append(row)
    return rows

def read_polylines(data):
    """Polyline (type 3) records of a .shp as lists of parts of (lon, lat)."""
    shape_type, = struct.unpack_from("<i", data, 32)
    if shape_type != 3:
        raise SystemExit(f"expected a polyline shapefile, got shape type {shape_type}")
    out, at = [], 100
    while at < len(data):
        _, words = struct.unpack_from(">ii", data, at)
        body = at + 8
        kind, = struct.unpack_from("<i", data, body)
        if kind == 0:
            out.append([])
        else:
            nparts, npoints = struct.unpack_from("<ii", data, body + 36)
            parts = list(struct.unpack_from(f"<{nparts}i", data, body + 44)) + [npoints]
            xy = np.frombuffer(data, dtype="<f8", count=npoints * 2, offset=body + 44 + 4 * nparts).reshape(-1, 2)
            out.append([xy[parts[i]:parts[i + 1]].tolist() for i in range(nparts)])
        at = body + words * 2
    return out

# ---- Fetching ----------------------------------------------------------------------------------------

def cached(inputs, name, url, data=None):
    path = os.path.join(inputs, name)
    if not os.path.exists(path):
        print("fetching", url if len(url) < 160 else url[:160] + "...")
        with urllib.request.urlopen(urllib.request.Request(url, data=data), timeout=300) as r:
            body = r.read()
        open(path + ".part", "wb").write(body)
        os.replace(path + ".part", path)
    return path

def sha256(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()

# ---- Water: USGS NHD ---------------------------------------------------------------------------------

NHD = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer"
# NHD feature types (FTYPE) kept, from the NHD data dictionary (USGS, "NHD Feature Catalog").
WATER_FTYPES = {390: "LakePond", 436: "Reservoir", 493: "Estuary", 445: "SeaOcean", 460: "StreamRiver", 312: "BayInlet"}
WATER_LAYERS = {12: "Waterbody - Large Scale", 9: "Area - Large Scale"}
MIN_WATER_M2 = 20000      # CHOSEN: 2 ha (about 140 m across); smaller ponds stay as NLCD water in the terrain tint
WATER_TOLERANCE_M = 4.0   # CHOSEN: under a fifth of the 1" DEM post spacing (23 m east, 31 m north here)

def fetch_nhd(inputs, bounds):
    s, w, n, e = bounds
    files, features = [], []
    for layer, title in WATER_LAYERS.items():
        where = "FTYPE IN (%s)" % ",".join(str(t) for t in WATER_FTYPES)
        offset = 0
        while True:
            q = {"geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": "4326", "outSR": "4326",
                 "spatialRel": "esriSpatialRelIntersects", "where": where, "outFields": "GNIS_NAME,FTYPE,FCODE,AREASQKM,FDATE,PERMANENT_IDENTIFIER",
                 "returnGeometry": "true", "geometryPrecision": "7", "orderByFields": "OBJECTID", "resultOffset": str(offset),
                 "resultRecordCount": "500", "f": "geojson"}
            url = f"{NHD}/{layer}/query?" + urllib.parse.urlencode(q)
            name = f"nhd-{layer}-{s:.2f}-{w:.2f}-{n:.2f}-{e:.2f}-{offset}.geojson"
            path = cached(inputs, name, url)
            page = json.load(open(path))
            files.append({"layer": layer, "title": title, "url": url, "sha256": sha256(path), "bytes": os.path.getsize(path)})
            features.extend(page["features"])
            if len(page["features"]) < 500:
                break
            offset += 500
    return features, files

def bake_water(inputs, bounds, tile_height, geoid, step):
    """`tile_height(lat, lon)` gives the DEM's ellipsoidal height; `geoid(lat, lon)` the geoid height."""
    to_xy, to_ll = metric(bounds)
    s, w, n, e = bounds
    (xmin, ymin), (xmax, ymax) = to_xy(s, w), to_xy(n, e)
    raw, files = fetch_nhd(inputs, bounds)
    out, dropped_holes, small = [], 0, 0
    for f in raw:
        p, g = f["properties"], f["geometry"]
        if g is None:
            continue
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        for poly in polys:
            rings = []
            for k, ring in enumerate(poly):
                xy = [to_xy(lat, lon) for lon, lat in ring[:-1]]
                xy = clip_ring(xy, xmin, ymin, xmax, ymax)
                if len(xy) < 3:
                    continue
                if k > 0 and any(abs(x - xmin) < 1e-6 or abs(x - xmax) < 1e-6 or abs(y - ymin) < 1e-6 or abs(y - ymax) < 1e-6 for x, y in xy):
                    dropped_holes += 1       # an island cut by the tile edge: kept as water rather than risk a bad ring
                    continue
                xy = simplify(xy, WATER_TOLERANCE_M, closed=True)
                if len(xy) < 3 or abs(ring_area(xy)) < (MIN_WATER_M2 if k == 0 else 400):
                    if k == 0:
                        break
                    continue
                # Outer rings anticlockwise, holes clockwise, in (east, north).
                if (ring_area(xy) > 0) != (k == 0):
                    xy.reverse()
                rings.append(xy)
            if not rings or ring_area(rings[0]) <= 0:
                small += 1               # outside the tile, or under MIN_WATER_M2 once clipped and simplified
                continue
            area = ring_area(rings[0]) + sum(ring_area(r) for r in rings[1:])
            level, inside, sampled = water_level(rings, to_ll, tile_height, step)
            out.append({"name": p.get("GNIS_NAME") or None, "ftype": p["FTYPE"], "type": WATER_FTYPES[p["FTYPE"]],
                        "fcode": p["FCODE"], "area_m2": round(area), "fdate": p.get("FDATE"),
                        "height": round(level, 2), "msl": round(level - geoid(*inside), 2), "inside": [round(inside[0], 6), round(inside[1], 6)],
                        "level_nodes": sampled, "id": p.get("PERMANENT_IDENTIFIER"),
                        "parts": [[to_ll(x, y) for x, y in r] for r in rings]})
    out.sort(key=lambda f: -f["area_m2"])
    return out, files, {"dropped_edge_islands": dropped_holes, "polygons_below_min_area": small}

def _inside(px, py, ring):
    """Even-odd test of many points against one ring (numpy)."""
    r = np.asarray(ring, dtype=np.float64)
    x0, y0 = np.roll(r[:, 0], 1), np.roll(r[:, 1], 1)
    x1, y1 = r[:, 0], r[:, 1]
    inside = np.zeros(px.shape, dtype=bool)
    for a, b, c, d in zip(x0, y0, x1, y1):
        if b == d:
            continue
        cross = ((b > py) != (d > py)) & (px < a + (py - b) * (c - a) / (d - b))
        inside ^= cross
    return inside

def _distance(px, py, ring):
    r = np.asarray(ring, dtype=np.float64)
    best = np.full(px.shape, np.inf)
    for (a, b), (c, d) in zip(np.roll(r, 1, axis=0), r):
        dx, dy = c - a, d - b
        L = dx * dx + dy * dy
        t = np.zeros(px.shape) if L == 0 else np.clip(((px - a) * dx + (py - b) * dy) / L, 0, 1)
        best = np.minimum(best, np.hypot(px - a - t * dx, py - b - t * dy))
    return best

def water_level(rings, to_ll, tile_height, step):
    """The water surface's height: 3DEP DEMs are hydro-flattened, so the nodes well inside a lake share
    one height. Takes nodes at least two posts inside the shore and returns their 90th percentile (robust
    to the few that a coarse polygon still puts on land), plus a point inside the water for checks."""
    outer = rings[0]
    xs, ys = [p[0] for p in outer], [p[1] for p in outer]
    lat_step = step * 111000.0
    margin = 2.2 * lat_step
    spacing = max(lat_step / 2, math.sqrt(max(ring_area(outer), 1.0) / 4000.0))    # about 4000 samples at most
    gx, gy = np.meshgrid(np.arange(min(xs) + spacing / 2, max(xs), spacing), np.arange(min(ys) + spacing / 2, max(ys), spacing))
    px, py = gx.ravel(), gy.ravel()
    inside = _inside(px, py, outer)
    for h in rings[1:]:
        inside &= ~_inside(px, py, h)
    px, py = px[inside], py[inside]
    heights, best = [], None
    if len(px):
        d = np.min([_distance(px, py, r) for r in rings], axis=0)
        k = int(np.argmax(d))
        best = (float(px[k]), float(py[k]))
        heights = [tile_height(*to_ll(float(x), float(y))) for x, y in zip(px[d > margin], py[d > margin])]
    if best is None:
        best = (sum(xs) / len(xs), sum(ys) / len(ys))
    if not heights:
        heights = [tile_height(*to_ll(*best))]
    return float(np.percentile(heights, 90)), to_ll(*best), len(heights)

# ---- Roads: Census TIGER/Line --------------------------------------------------------------------------

TIGER = "https://www2.census.gov/geo/tiger/TIGER{year}/PRISECROADS/tl_{year}_{state}_prisecroads.zip"
# MAF/TIGER Feature Class Codes (Census, "MTFCC" definitions in the TIGER/Line technical documentation).
MTFCC = {"S1100": "Primary Road", "S1200": "Secondary Road"}
ROAD_TOLERANCE_M = 3.0    # CHOSEN: well under a lane width (3.7 m), so curves and interchanges keep their shape

def states_for(bounds, states=None):
    """FIPS codes of the states the tile touches: New York always; Connecticut (Greenwich) east of W73.73 north of
    N40.95; New Jersey (the Hudson's west bank, Fort Lee to Bayonne) west of W73.90. The Westchester tile gives the same
    two states as before."""
    if states:
        return list(states)                    # a region baked by bake/region.py names its states (FAA NASR's)
    s, w, n, e = bounds
    out = ["36"]
    if e > -73.73 and n > 40.95: out.append("09")
    if w < -73.90: out.append("34")
    return out

def bake_roads(inputs, bounds, year, states=None):
    to_xy, to_ll = metric(bounds)
    s, w, n, e = bounds
    (xmin, ymin), (xmax, ymax) = to_xy(s, w), to_xy(n, e)
    files, out = [], []
    for state in states_for(bounds, states):
        url = TIGER.format(year=year, state=state)
        path = cached(inputs, os.path.basename(url), url)
        files.append({"url": url, "sha256": sha256(path), "bytes": os.path.getsize(path)})
        with zipfile.ZipFile(path) as z:
            stem = os.path.basename(url)[:-4]
            rows = read_dbf(z.read(stem + ".dbf"))
            shapes = read_polylines(z.read(stem + ".shp"))
        for row, parts in zip(rows, shapes):
            if row is None or row["MTFCC"] not in MTFCC:
                continue
            for part in parts:
                if not any(w <= lon <= e and s <= lat <= n for lon, lat in part):
                    # Lines may cross the tile with no vertex inside it: test the segments too.
                    lo = [min(p[0] for p in part), min(p[1] for p in part), max(p[0] for p in part), max(p[1] for p in part)]
                    if lo[2] < w or lo[0] > e or lo[3] < s or lo[1] > n:
                        continue
                xy = [to_xy(lat, lon) for lon, lat in part]
                for piece in clip_polyline(xy, xmin, ymin, xmax, ymax):
                    piece = simplify(piece, ROAD_TOLERANCE_M)
                    if sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(piece, piece[1:])) < 30:
                        continue
                    out.append({"name": row["FULLNAME"] or None, "mtfcc": row["MTFCC"], "rttyp": row.get("RTTYP") or None,
                                "parts": [[to_ll(x, y) for x, y in piece]]})
    out.sort(key=lambda f: (f["mtfcc"], f["name"] or ""))
    return out, files

# ---- Land cover: MRLC Annual NLCD ---------------------------------------------------------------------

NLCD_WCS = "https://www.mrlc.gov/geoserver/ows"
NLCD_COVERAGE = "mrlc_Land-Cover-Native_conus_year_data:Land-Cover-Native_conus_year_data"
# NLCD land cover legend (MRLC, "National Land Cover Database Class Legend and Description").
NLCD_CLASSES = {11: "Open Water", 12: "Perennial Ice/Snow", 21: "Developed, Open Space", 22: "Developed, Low Intensity",
                23: "Developed, Medium Intensity", 24: "Developed, High Intensity", 31: "Barren Land (Rock/Sand/Clay)",
                41: "Deciduous Forest", 42: "Evergreen Forest", 43: "Mixed Forest", 52: "Shrub/Scrub", 71: "Grassland/Herbaceous",
                81: "Pasture/Hay", 82: "Cultivated Crops", 90: "Woody Wetlands", 95: "Emergent Herbaceous Wetlands"}

def bake_landcover(inputs, info, year):
    import rasterio
    from rasterio.crs import CRS
    from rasterio.warp import reproject, transform, Resampling
    from rasterio.transform import from_origin
    s, w, step, rows, cols = info["south"], info["west"], info["step_arcsec"] / 3600.0, info["rows"], info["cols"]
    n, e = s + (rows - 1) * step, w + (cols - 1) * step
    xs, ys = transform(CRS.from_epsg(4269), CRS.from_epsg(5070), [w, e, w, e], [s, s, n, n])
    # Snap the request to the 30 m grid (origin -2415585, 3314805, from the coverage description) with a margin.
    snap = lambda v, o, f: o + 30 * f((v - o) / 30)
    x0, x1 = snap(min(xs) - 300, -2415585, math.floor), snap(max(xs) + 300, -2415585, math.ceil)
    y0, y1 = snap(min(ys) - 300, 3314805, math.floor), snap(max(ys) + 300, 3314805, math.ceil)
    time = f"{year}-01-01T00:00:00.000Z"
    q = {"service": "WCS", "version": "1.0.0", "request": "GetCoverage", "coverage": NLCD_COVERAGE, "crs": "EPSG:5070",
         "bbox": f"{x0},{y0},{x1},{y1}", "resx": "30", "resy": "30", "format": "GeoTIFF", "time": time}
    url = NLCD_WCS + "?" + urllib.parse.urlencode(q)
    path = cached(inputs, f"nlcd-{year}-{x0}-{y0}-{x1}-{y1}.tif", url)
    target = from_origin(w - step / 2, n + step / 2, step, step)
    grid = np.zeros((rows, cols), dtype=np.uint8)
    with rasterio.open(path) as src:
        if src.crs.to_epsg() != 5070:
            raise SystemExit(f"NLCD came back in {src.crs}, expected EPSG:5070")
        reproject(rasterio.band(src, 1), grid, dst_transform=target, dst_crs=CRS.from_epsg(4269), resampling=Resampling.nearest,
                  src_nodata=250, dst_nodata=0)
        source = {"url": url, "sha256": sha256(path), "bytes": os.path.getsize(path), "crs": str(src.crs), "nodata": 250}
    grid = grid[::-1]                                             # row 0 south, like the tile
    bad = sorted(set(np.unique(grid).tolist()) - set(NLCD_CLASSES))
    if bad:
        raise SystemExit(f"land cover has values outside the NLCD legend: {bad}")
    values, counts = np.unique(grid, return_counts=True)
    histogram = {str(int(v)): int(c) for v, c in zip(values, counts)}
    return grid, source, histogram

# ---- All of it ---------------------------------------------------------------------------------------

def bake(out, inputs, world, tile, tiger_year=2025, nlcd_year=2025):
    """`world` is the manifest being written; `tile` gives `height(lat, lon)` and `geoid(lat, lon)`.
    Writes the three products and returns their manifest entries and sources."""
    info = world["terrain"]
    bounds = (info["south"], info["west"], info["north"], info["east"])
    entries, sources = {}, {}
    def write(kind, ext, data, meta):
        sha = hashlib.sha256(data).hexdigest()
        name = f"{kind}-{sha[:12]}.{ext}.bin"
        for old in os.listdir(out):
            if old.startswith(kind + "-") and old.endswith(f".{ext}.bin"):
                os.remove(os.path.join(out, old))
        open(os.path.join(out, name), "wb").write(data)
        entries[kind] = {"file": name, "sha256": sha, "bytes": len(data),
                         "bounds": dict(zip(("south", "west", "north", "east"), bounds)), **meta}

    water, files, notes = bake_water(inputs, bounds, tile.height, tile.geoid, info["step_arcsec"] / 3600.0)
    write("water", "simvec", encode_vectors("water", bounds, water), {
        "features": len(water), "rings": sum(len(f["parts"]) for f in water), "points": sum(len(r) for f in water for r in f["parts"]),
        "named": sorted({f["name"] for f in water if f["name"]}), "min_area_m2": MIN_WATER_M2, "tolerance_m": WATER_TOLERANCE_M,
        "heights": "ellipsoidal, from the hydro-flattened 3DEP tile (90th percentile of nodes 2 posts inside the shore)", **notes})
    sources["water"] = {"product": "USGS National Hydrography Dataset (NHD), high resolution", "service": NHD,
                        "vintage": "service data refreshed October 2026 (service copyright text); per-feature FDATE kept",
                        "licence": "Public domain (U.S. Government work); NHD use constraints: none",
                        "ftypes": {str(k): v for k, v in WATER_FTYPES.items()}, "files": files}

    roads, files = bake_roads(inputs, bounds, tiger_year, world.get("states"))
    by_class = {}
    for f in roads:
        p = f["parts"][0]
        to_xy, _ = metric(bounds)
        length = sum(math.dist(to_xy(*a), to_xy(*b)) for a, b in zip(p, p[1:]))
        by_class[f["mtfcc"]] = by_class.get(f["mtfcc"], 0) + length
    write("roads", "simvec", encode_vectors("roads", bounds, roads), {
        "features": len(roads), "points": sum(len(p) for f in roads for p in f["parts"]), "tolerance_m": ROAD_TOLERANCE_M,
        "length_km": {k: round(v / 1000, 1) for k, v in sorted(by_class.items())}, "mtfcc": MTFCC})
    sources["roads"] = {"product": f"US Census Bureau TIGER/Line Shapefiles {tiger_year}, Primary and Secondary Roads",
                        "vintage": f"TIGER/Line {tiger_year}", "licence": "Public domain (U.S. Government work)", "files": files}

    grid, source, histogram = bake_landcover(inputs, info, nlcd_year)
    write("landcover", "simgrid", encode_grid(grid, info["south"], info["west"], info["step_arcsec"] / 3600.0), {
        "rows": int(grid.shape[0]), "cols": int(grid.shape[1]), "encoding": "u8 NLCD class per terrain node, row 0 south, zlib",
        "classes": {str(k): v for k, v in NLCD_CLASSES.items()}, "histogram": histogram, "resampling": "nearest 30 m cell to each node"})
    sources["landcover"] = {"product": "MRLC Annual NLCD Collection 1.2, Land Cover (CONUS, 30 m)", "vintage": f"product year {nlcd_year} (WCS time {nlcd_year}-01-01)",
                            "released": "2026-06-30 (USGS EROS announcement of Collection 1.2)",
                            "licence": "Public domain (U.S. Government work)", **source}
    return entries, sources

class Tile:
    """The baked SIMTILE1 read back: bilinear ellipsoidal height and geoid height, as web/world.js computes them."""
    def __init__(self, data):
        if data[:8] != b"SIMTILE1":
            raise SystemExit("not a terrain tile")
        self.rows, self.cols = struct.unpack_from("<II", data, 8)
        self.south, self.west, self.step = struct.unpack_from("<ddd", data, 16)
        scale, offset = struct.unpack_from("<dd", data, 40)
        gr, gc = struct.unpack_from("<II", data, 56)
        at = 64 + gr * gc * 4
        self.lattice = np.frombuffer(data, dtype="<f4", count=gr * gc, offset=64).reshape(gr, gc).astype(np.float64)
        self.heights = np.frombuffer(data, dtype="<u2", count=self.rows * self.cols, offset=at).reshape(self.rows, self.cols) * scale + offset
    def _cell(self, pos, n):
        c = min(max(pos, 0.0), n - 1.0)
        i = min(int(math.floor(c)), n - 2)
        return i, c - i
    def height(self, lat, lon):
        i, ty = self._cell((lat - self.south) / self.step, self.rows)
        j, tx = self._cell((lon - self.west) / self.step, self.cols)
        h = self.heights
        return float((h[i, j] * (1 - tx) + h[i, j + 1] * tx) * (1 - ty) + (h[i + 1, j] * (1 - tx) + h[i + 1, j + 1] * tx) * ty)
    def geoid(self, lat, lon):
        gr, gc = self.lattice.shape
        i, ty = self._cell((lat - self.south) / (self.step * (self.rows - 1)) * (gr - 1), gr)
        j, tx = self._cell((lon - self.west) / (self.step * (self.cols - 1)) * (gc - 1), gc)
        g = self.lattice
        return float((g[i, j] * (1 - tx) + g[i, j + 1] * tx) * (1 - ty) + (g[i + 1, j] * (1 - tx) + g[i + 1, j + 1] * tx) * ty)
