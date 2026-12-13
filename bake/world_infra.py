"""Infrastructure of a region for the hero renderer's roads / infrastructure / life part: obstacles, power lines,
railways and passenger stations, as one small JSON product with a manifest beside it.

    python bake/world_infra.py --south 40.95 --west -73.85 --north 41.20 --east -73.60 --states NY,CT

Everything here is derived from United States Government works (public domain, 17 U.S.C. 105). No OpenStreetMap:
transmission lines whose own HIFLD SOURCE attribute names OpenStreetMap are left out and counted in the manifest.

  obstacles  FAA Digital Obstacle File, the daily CSV. The DOF's own codes are kept; `dof_codes` is the legend,
             copied from the FAA's DOF README (the fixed-width format description; the CSV carries the same fields).
  power      HIFLD "Electric Power Transmission Lines" (ORNL for DHS), queried from an ArcGIS feature service that
             still carries it. Clipped to the bounds plus a margin. Underground lines are skipped and counted.
  rails      Census TIGER/Line Rails (national file), clipped to the bounds, joined end to end by name, simplified.
  stations   US DOT BTS National Transportation Atlas Database, Intermodal Passenger Connectivity Database: the
             facilities with rail service that lie within STATION_RAIL_M of a railway of this product.

Output: <out>/infra-<sha12>.json (the product) and <out>/infra.json (the manifest: file, sha256, bytes, sources with
the sha256 of every download, the bake command, counts). Coordinates are [lat, lon] to 6 decimals (about 0.1 m);
heights are metres to 0.1.
"""
import argparse, csv, datetime, hashlib, io, json, math, os, struct, sys, urllib.parse, urllib.request, zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from surroundings import metric, simplify, clip_polyline   # noqa: E402  (pure python; numpy only)

UA = {"User-Agent": "Mozilla/5.0 (data-bake)"}
FT = 0.3048
US_GOV = "Public domain: a work of the United States Government (17 U.S.C. 105)"

DOF_URL = "https://aeronav.faa.gov/Obst_Data/DAILY_DOF_CSV.ZIP"
DOF_README = "https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/dof/media/DOF_README_05-21-2026.pdf"
# Copied from the FAA "OAS Digital Obstacle File (DOF)" README of May 21, 2026 (DOF_README above), "THE DOF FORMAT".
DOF_CODES = {
    "source": DOF_README,
    "verified": {"O": "verified", "U": "unverified"},
    "lighting": {"R": "Red", "D": "Medium intensity White Strobe & Red", "H": "High Intensity White Strobe & Red",
                 "M": "Medium Intensity White Strobe", "S": "High Intensity White Strobe", "F": "Flood",
                 "C": "Dual Medium Catenary", "W": "Synchronized Red Lighting", "L": "Lighted (Type Unknown)",
                 "N": "None", "U": "Unknown"},
    "marking": {"P": "Orange or Orange and White Paint", "W": "White Paint Only", "M": "Marked", "F": "Flag Marker",
                "S": "Spherical Marker", "N": "None", "U": "Unknown"},
    "accuracy_horizontal": {"1": "+-20 ft", "2": "+-50 ft", "3": "+-100 ft", "4": "+-250 ft", "5": "+-500 ft",
                            "6": "+-1000 ft", "7": "+-1/2 NM", "8": "+-1 NM", "9": "Unknown"},
    "accuracy_vertical": {"A": "+-3 ft", "B": "+-10 ft", "C": "+-20 ft", "D": "+-50 ft", "E": "+-125 ft",
                          "F": "+-250 ft", "G": "+-500 ft", "H": "+-1000 ft", "I": "Unknown"},
    "heights": "AGL HT and AMSL HT are whole feet in the DOF; agl and amsl here are those values in metres",
}

POWER_URL = "https://services1.arcgis.com/Hp6G80Pky0om7QvQ/arcgis/rest/services/Electric_Power_Transmission_Lines/FeatureServer/0"
POWER_MARGIN_M = 2000.0
RAILS_URL = "https://www2.census.gov/geo/tiger/TIGER{year}/RAILS/tl_{year}_us_rails.zip"
RAIL_TOLERANCE_M = 2.0     # CHOSEN: about a rail gauge (1.435 m), so curves keep their shape at eye height
RAIL_MIN_M = 5.0           # clipped slivers shorter than this are dropped
STATIONS_URL = "https://services.arcgis.com/xOi1kZaI0eWDREZv/arcgis/rest/services/NTAD_Intermodal_Passenger_Connectivity_Database/FeatureServer/0"
STATION_RAIL_M = 250.0     # CHOSEN: a station's point is its building or platform; farther than this from any track
                           # it is a bus terminal that merely lists a rail connection

# ---- fetching ---------------------------------------------------------------------------------------

def fetch(dl, sub, name, url):
    """Download once into its own directory under the cache; returns the path."""
    folder = os.path.join(dl, sub)
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        print("fetching", url[:200], flush=True)
        with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=900) as r:
            body = r.read()
        with open(path + ".part", "wb") as f:
            f.write(body)
        os.replace(path + ".part", path)
    return path

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

def source(name, url, path, licence, **more):
    day = datetime.datetime.fromtimestamp(os.path.getmtime(path), datetime.timezone.utc).date().isoformat()
    return {"name": name, "url": url, "licence": licence, "retrieved": day, "sha256": sha256(path),
            "bytes": os.path.getsize(path), **more}

def arcgis_query(dl, sub, layer, envelope, tag):
    """Every feature of a layer intersecting (west, south, east, north), as GeoJSON in EPSG:4326, paged."""
    features, paths, urls, offset = [], [], [], 0
    while True:
        q = {"where": "1=1", "geometry": ",".join(f"{v:.6f}" for v in envelope), "geometryType": "esriGeometryEnvelope",
             "inSR": 4326, "spatialRel": "esriSpatialRelIntersects", "outFields": "*", "outSR": 4326, "f": "geojson",
             "orderByFields": "OBJECTID", "resultOffset": offset}
        url = layer + "/query?" + urllib.parse.urlencode(q)
        key = hashlib.sha256(url.encode()).hexdigest()[:12]
        path = fetch(dl, sub, f"{tag}-{key}.geojson", url)
        page = json.load(open(path))
        if "features" not in page:
            os.remove(path)
            raise SystemExit(f"{layer}: {str(page)[:300]}")
        features += page["features"]
        paths.append(path)
        urls.append(url)
        if not (page.get("exceededTransferLimit") or page.get("properties", {}).get("exceededTransferLimit")) or not page["features"]:
            return features, paths, urls
        offset += len(page["features"])

# ---- geometry ---------------------------------------------------------------------------------------

def length(line):
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(line, line[1:]))

def ll(to_ll, x, y):
    lat, lon = to_ll(x, y)
    return [round(lat, 6), round(lon, 6)]

def join(lines):
    """Join polylines end to end where exactly two ends meet (within a centimetre); branches stay apart."""
    lines = [list(l) for l in lines if len(l) > 1]
    node = lambda p: (round(p[0], 2), round(p[1], 2))
    while True:
        ends = {}
        for i, l in enumerate(lines):
            for which in (0, -1):
                ends.setdefault(node(l[which]), []).append((i, which))
        pair = next(((a, b) for a, b in (v for v in ends.values() if len(v) == 2) if a[0] != b[0]), None)
        if pair is None:
            return lines
        (i, wi), (j, wj) = pair
        a = lines[i] if wi == -1 else lines[i][::-1]      # a ends at the node
        b = lines[j] if wj == 0 else lines[j][::-1]       # b starts at it
        lines[i] = a + b[1:]
        del lines[j]

def point_to_line(p, line):
    best = float("inf")
    for (x0, y0), (x1, y1) in zip(line, line[1:]):
        dx, dy = x1 - x0, y1 - y0
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((p[0] - x0) * dx + (p[1] - y0) * dy) / l2))
        best = min(best, math.hypot(p[0] - x0 - t * dx, p[1] - y0 - t * dy))
    return best

# ---- obstacles: FAA DOF -----------------------------------------------------------------------------

def bake_obstacles(dl, bounds, states):
    s, w, n, e = bounds
    path = fetch(dl, "dof", os.path.basename(DOF_URL), DOF_URL)
    out, outside_states = [], {}
    with zipfile.ZipFile(path) as z:
        member = next(i for i in z.infolist() if i.filename.upper().endswith(".CSV"))
        stamp = "%04d-%02d-%02d" % member.date_time[:3]
        with z.open(member) as f:
            for row in csv.DictReader(io.TextIOWrapper(f, "latin-1")):
                try:
                    lat, lon = float(row["LATDEC"]), float(row["LONDEC"])
                except (TypeError, ValueError):
                    continue
                if not (s <= lat <= n and w <= lon <= e):
                    continue
                row = {k: (v or "").strip() for k, v in row.items() if k}
                if states and row["STATE"] not in states:
                    outside_states[row["STATE"]] = outside_states.get(row["STATE"], 0) + 1
                out.append({"id": row["OAS"], "ll": [round(lat, 6), round(lon, 6)],
                            "agl": round(int(row["AGL"]) * FT, 1), "amsl": round(int(row["AMSL"]) * FT, 1),
                            "type": row["TYPE"], "lighting": row["LIGHTING"], "marking": row["MARKING"],
                            "verified": row["VERIFIED STATUS"] == "O", "quantity": int(row["QUANTITY"] or 1),
                            "accuracy": row["ACCURACY"]})
    out.sort(key=lambda o: o["id"])
    src = source("FAA Digital Obstacle File (DOF), daily CSV", DOF_URL, path, US_GOV + ", Federal Aviation Administration",
                 member=member.filename, member_date=stamp, documentation=DOF_README)
    return out, [src], {"in_bounds_outside_states": outside_states}

# ---- power: HIFLD transmission lines ----------------------------------------------------------------

def bake_power(dl, bounds, layer):
    to_xy, to_ll = metric(bounds)
    s, w, n, e = bounds
    (xmin, ymin), (xmax, ymax) = to_xy(s, w), to_xy(n, e)
    m = POWER_MARGIN_M
    (lat0, lon0), (lat1, lon1) = to_ll(xmin - m, ymin - m), to_ll(xmax + m, ymax + m)
    features, paths, urls = arcgis_query(dl, "power", layer, (lon0, lat0, lon1, lat1), "power")
    out, note = [], {"features": len(features), "underground": 0, "underground_km": 0.0,
                     "openstreetmap_attributed": 0, "openstreetmap_attributed_km_by_kv": {}}
    for f in features:
        p, g = f["properties"], f["geometry"]
        if not g:
            continue
        parts = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
        pieces = []
        for part in parts:
            pieces += clip_polyline([to_xy(lat, lon) for lon, lat in (c[:2] for c in part)], xmin - m, ymin - m, xmax + m, ymax + m)
        km = sum(length(x) for x in pieces) / 1000
        if not pieces:
            continue
        kind = (p.get("TYPE") or "").strip()
        kv = p.get("VOLTAGE")
        kv = None if kv is None or kv <= 0 else (int(kv) if float(kv).is_integer() else kv)
        if "UNDERGROUND" in kind.upper():
            note["underground"] += 1
            note["underground_km"] = round(note["underground_km"] + km, 2)
            continue
        if "openstreetmap" in (p.get("SOURCE") or "").lower().replace(" ", ""):
            # HIFLD says this line's geometry came (in part) from OpenStreetMap: ODbL, not ours to ship.
            note["openstreetmap_attributed"] += 1
            k = str(kv)
            note["openstreetmap_attributed_km_by_kv"][k] = round(note["openstreetmap_attributed_km_by_kv"].get(k, 0) + km, 2)
            continue
        owner = (p.get("OWNER") or "").strip()
        for piece in pieces:
            out.append({"kv": kv, "type": kind or None, "owner": None if owner in ("", "NOT AVAILABLE") else owner,
                        "pts": [ll(to_ll, x, y) for x, y in piece], "id": p.get("ID"),
                        "hifld_source": p.get("SOURCE")})
    out.sort(key=lambda f: (-(f["kv"] or 0), f["id"] or ""))
    licence = ("HIFLD Electric Power Transmission Lines (Oak Ridge National Laboratory for the Department of Homeland "
               "Security): a United States Government work. This copy is a feature service in the federal GeoPlatform "
               "ArcGIS Online organisation (item 8ac33965336e498cbe35cd238b3f1ee6, uploaded 2023-09-05); the item "
               "carries no licence text. Per-feature SOURCE attributes are honoured: lines HIFLD attributes to "
               "OpenStreetMap are excluded")
    srcs = [source("HIFLD Electric Power Transmission Lines (feature service query)", u, p, licence) for u, p in zip(urls, paths)]
    return out, srcs, note

# ---- rails: Census TIGER/Line -----------------------------------------------------------------------

def dbf_reader(data):
    """Row accessor for a dBase table: row(i) -> dict (None when deleted), and the row count."""
    count, header_len, record_len = struct.unpack_from("<IHH", data, 4)
    fields, at = [], 32
    while data[at] != 0x0D:
        fields.append((data[at:at + 11].split(b"\0")[0].decode("ascii"), data[at + 16]))
        at += 32
    def row(i):
        base = header_len + i * record_len
        if data[base] == 0x2A:
            return None
        out, off = {}, base + 1
        for name, size in fields:
            out[name] = data[off:off + size].decode("utf-8", "replace").strip()
            off += size
        return out
    return row, count

def polylines_in(data, w, s, e, n):
    """(record index, parts of (lon, lat)) for the polyline records whose bounding box meets the rectangle."""
    shape_type, = struct.unpack_from("<i", data, 32)
    if shape_type != 3:
        raise SystemExit(f"expected a polyline shapefile, got shape type {shape_type}")
    at, index = 100, 0
    while at < len(data):
        _, words = struct.unpack_from(">ii", data, at)
        body = at + 8
        kind, = struct.unpack_from("<i", data, body)
        if kind == 3:
            x0, y0, x1, y1 = struct.unpack_from("<4d", data, body + 4)
            if not (x1 < w or x0 > e or y1 < s or y0 > n):
                nparts, npoints = struct.unpack_from("<ii", data, body + 36)
                parts = list(struct.unpack_from(f"<{nparts}i", data, body + 44)) + [npoints]
                xy = struct.unpack_from(f"<{npoints * 2}d", data, body + 44 + 4 * nparts)
                pts = list(zip(xy[0::2], xy[1::2]))
                yield index, [pts[parts[i]:parts[i + 1]] for i in range(nparts)]
        at = body + words * 2
        index += 1

def bake_rails(dl, bounds, year):
    to_xy, to_ll = metric(bounds)
    s, w, n, e = bounds
    (xmin, ymin), (xmax, ymax) = to_xy(s, w), to_xy(n, e)
    url = RAILS_URL.format(year=year)
    path = fetch(dl, "rails", os.path.basename(url), url)
    stem = os.path.basename(url)[:-4]
    groups, raw = {}, 0
    with zipfile.ZipFile(path) as z:
        row, _ = dbf_reader(z.read(stem + ".dbf"))
        for index, parts in polylines_in(z.read(stem + ".shp"), w, s, e, n):
            r = row(index)
            if r is None:
                continue
            for part in parts:
                for piece in clip_polyline([to_xy(lat, lon) for lon, lat in part], xmin, ymin, xmax, ymax):
                    raw += 1
                    groups.setdefault((r["FULLNAME"], r["MTFCC"]), []).append(piece)
    out, lines_xy = [], []
    for (name, mtfcc), pieces in sorted(groups.items()):
        for line in join(pieces):
            line = simplify(line, RAIL_TOLERANCE_M)
            if length(line) < RAIL_MIN_M:
                continue
            lines_xy.append((name, line))
            out.append({"name": name or None, "mtfcc": mtfcc, "pts": [ll(to_ll, x, y) for x, y in line]})
    src = source(f"US Census Bureau TIGER/Line {year} Rails (national)", url, path, US_GOV + ", US Census Bureau")
    return out, [src], {"pieces_before_join": raw}, lines_xy

# ---- stations: BTS NTAD IPCD ------------------------------------------------------------------------

def bake_stations(dl, bounds, rails_xy):
    to_xy, _ = metric(bounds)
    s, w, n, e = bounds
    features, paths, urls = arcgis_query(dl, "stations", STATIONS_URL, (w, s, e, n), "ipcd")
    out, far = [], []
    for f in features:
        p, g = f["properties"], f["geometry"]
        if not g or p.get("MODE_RAIL") != 1:
            continue
        lon, lat = g["coordinates"][:2]
        if not (s <= lat <= n and w <= lon <= e):
            continue
        xy = to_xy(lat, lon)
        d, line = min(((point_to_line(xy, l), name) for name, l in rails_xy), default=(float("inf"), None), key=lambda t: t[0])
        name = (p.get("FAC_NAME") or "").strip()
        if d > STATION_RAIL_M:
            far.append({"name": name, "city": p.get("CITY"), "metres_to_rail": None if d == float("inf") else round(d)})
            continue
        kinds = [k for k, key in (("intercity", "RAIL_I"), ("commuter", "RAIL_C"), ("heavy", "RAIL_H"), ("light", "RAIL_LIGHT")) if p.get(key) == 1]
        out.append({"name": name, "ll": [round(lat, 6), round(lon, 6)], "line": line or None,
                    "city": (p.get("CITY") or "").strip() or None, "service": kinds, "fac_type": p.get("FAC_TYPE"), "rail_m": round(d, 1)})
    out.sort(key=lambda t: (-t["ll"][0], t["ll"][1]))
    licence = ("NTAD (US DOT Bureau of Transportation Statistics): \"a work of the United States government as defined in "
               "17 U.S.C. 101 and as such are not protected by any U.S. copyrights. This work is available for "
               "unrestricted public use.\" (the layer's own copyright text)")
    srcs = [source("US DOT BTS NTAD Intermodal Passenger Connectivity Database (IPCD), feature service query", u, p, licence)
            for u, p in zip(urls, paths)]
    return out, srcs, {"rail_facilities_too_far_from_track": far}

# ---- main -------------------------------------------------------------------------------------------

def tally(items, key):
    out = {}
    for it in items:
        out[key(it)] = out.get(key(it), 0) + 1
    return dict(sorted(out.items(), key=lambda kv: (-kv[1], str(kv[0]))))

def km_by(items, bounds, key):
    to_xy, _ = metric(bounds)
    out = {}
    for it in items:
        out[key(it)] = out.get(key(it), 0.0) + length([to_xy(lat, lon) for lat, lon in it["pts"]]) / 1000
    return {str(k): round(v, 2) for k, v in sorted(out.items(), key=lambda kv: -kv[1])}

def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    for name in ("south", "west", "north", "east"):
        ap.add_argument("--" + name, type=float, required=True)
    ap.add_argument("--states", default="", help="postal codes the region is expected to touch (a check on the DOF rows; nothing is dropped by it)")
    ap.add_argument("--out", default=os.path.join(here, "..", "web", "lab", "hero", "world", "baked"))
    ap.add_argument("--dl", default=os.path.expanduser("~/code/gradsim-data/work/infra-dl"), help="download cache")
    ap.add_argument("--tiger-year", type=int, default=2025)
    ap.add_argument("--power-layer", default=POWER_URL, help="ArcGIS feature layer carrying HIFLD transmission lines")
    ap.add_argument("--no-stations", action="store_true")
    a = ap.parse_args()
    bounds = (a.south, a.west, a.north, a.east)
    states = [t.strip().upper() for t in a.states.split(",") if t.strip()]
    out_dir = os.path.normpath(a.out)
    os.makedirs(out_dir, exist_ok=True)

    sources, notes = [], {}
    obstacles, src, note = bake_obstacles(a.dl, bounds, states)
    sources += src; notes["obstacles"] = note
    try:
        power, src, note = bake_power(a.dl, bounds, a.power_layer)
        sources += src; notes["power"] = note
        power_note = (f"HIFLD Electric Power Transmission Lines via {a.power_layer}: {note['features']} features meet the bounds "
                      f"plus {POWER_MARGIN_M / 1000:g} km; {note['underground']} underground skipped; {note['openstreetmap_attributed']} "
                      f"overhead lines EXCLUDED because their HIFLD SOURCE attribute names OpenStreetMap (ODbL); {len(power)} kept.")
    except (OSError, ValueError) as ex:
        power, power_note = [], f"no public-domain transmission line source was reachable ({ex}); nothing was substituted"
    rails, src, note, rails_xy = bake_rails(a.dl, bounds, a.tiger_year)
    sources += src; notes["rails"] = note
    stations, stations_note = [], "not baked (--no-stations)"
    if not a.no_stations:
        try:
            stations, src, note = bake_stations(a.dl, bounds, rails_xy)
            sources += src; notes["stations"] = note
            stations_note = (f"IPCD facilities with MODE_RAIL = 1 within {STATION_RAIL_M:g} m of a TIGER railway; `line` is the "
                             "FULLNAME of the nearest TIGER rail (derived, not an IPCD attribute) and `rail_m` the distance to it; "
                             "`fac_type` is the raw IPCD FAC_TYPE code (the layer publishes no legend: the rail stations seen "
                             "carry 11, a bus terminal listing a rail connection carries 2); IPCD was last updated in 2022")
        except (OSError, ValueError) as ex:
            stations_note = f"BTS NTAD station layer not reachable ({ex})"

    product = {"format": 1, "generated": datetime.date.today().isoformat(),
               "bounds": {"south": a.south, "west": a.west, "north": a.north, "east": a.east},
               "coordinates": "[lat, lon] WGS 84, 6 decimals; heights metres",
               "dof_codes": DOF_CODES, "obstacles": obstacles,
               "power": power, "power_note": power_note, "power_margin_m": POWER_MARGIN_M,
               "rails": rails, "stations": stations, "stations_note": stations_note}
    body = json.dumps(product, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    digest = hashlib.sha256(body).hexdigest()
    name = f"infra-{digest[:12]}.json"
    manifest_path = os.path.join(out_dir, "infra.json")
    if os.path.exists(manifest_path):       # drop the product this bake replaces
        old = json.load(open(manifest_path)).get("file", "")
        if old.startswith("infra-") and old != name and os.path.exists(os.path.join(out_dir, old)):
            os.remove(os.path.join(out_dir, old))
    with open(os.path.join(out_dir, name), "wb") as f:
        f.write(body)
    command = (f"python bake/world_infra.py --south {a.south:g} --west {a.west:g} --north {a.north:g} --east {a.east:g}"
               + (f" --states {','.join(states)}" if states else "")
               + (f" --tiger-year {a.tiger_year}" if a.tiger_year != 2025 else "")
               + (f" --power-layer {a.power_layer}" if a.power_layer != POWER_URL else "")
               + (" --no-stations" if a.no_stations else ""))
    counts = {"obstacles": len(obstacles), "obstacles_by_type": tally(obstacles, lambda o: o["type"]),
              "obstacles_by_lighting": tally(obstacles, lambda o: o["lighting"]),
              "obstacles_verified": sum(o["verified"] for o in obstacles),
              "power_lines": len(power), "power_km_by_kv": km_by(power, bounds, lambda p: p["kv"]),
              "rails": len(rails), "rail_km_by_name": km_by(rails, bounds, lambda r: r["name"]),
              "rail_km": round(sum(km_by(rails, bounds, lambda r: 0).values()), 2), "stations": len(stations)}
    manifest = {"file": name, "sha256": digest, "bytes": len(body), "format": 1, "generated": product["generated"],
                "bounds": product["bounds"], "states": states, "command": command, "sources": sources, "counts": counts,
                "power_note": power_note, "stations_note": stations_note, "notes": notes}
    with open(manifest_path, "w") as f:
        json.dump(manifest, f, indent=1, ensure_ascii=False)
        f.write("\n")
    print(json.dumps({"file": os.path.join(out_dir, name), "bytes": len(body), "counts": counts, "notes": notes}, indent=1))
    if len(body) > 1_500_000:
        raise SystemExit(f"{name} is {len(body)} bytes: over the 1.5 MB budget")

if __name__ == "__main__":
    main()
