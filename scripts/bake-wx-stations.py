"""Bake worker/stations.js: every station that reports METARs, from the NOAA Aviation Weather Center's station list
(https://aviationweather.gov/data/cache/stations.cache.json.gz, US Government work, public domain).

python3 -I scripts/bake-wx-stations.py all.json worker/stations.js (all.json: that file, unzipped)."""
import sys, json

src, out = sys.argv[1], sys.argv[2]
rows = sorted({(s["icaoId"], round(s["lat"], 3), round(s["lon"], 3), int(round(s.get("elev") or 0)))
               for s in json.load(open(src))
               if s.get("icaoId") and len(s["icaoId"]) == 4 and s["icaoId"].isalnum() and "METAR" in (s.get("siteType") or [])
               and s.get("lat") is not None and s.get("lon") is not None})
text = ";".join(f"{i},{la:g},{lo:g},{e}" for i, la, lo, e in rows)
with open(out, "w") as f:
    f.write(f"""// Stations that report METARs ({len(rows)}): ICAO, latitude, longitude (deg), elevation (m), from the NOAA Aviation
// Weather Center's station list (aviationweather.gov/data/cache/stations.cache.json.gz; US Government work, public
// domain). Made by scripts/bake-wx-stations.py.
const TEXT = "{text}";
let list = null;
/** [{{ icao, lat, lon, elevation }}] */
export function stations() {{
  list ??= TEXT.split(";").map((r) => {{ const [icao, lat, lon, e] = r.split(","); return {{ icao, lat: +lat, lon: +lon, elevation: +e }}; }});
  return list;
}}
/** The station nearest a point (great circle), with its distance in km; `skip` is a set of ICAO ids to pass over. */
export function nearestStation(lat, lon, skip = null) {{
  const rad = Math.PI / 180, s1 = Math.sin(lat * rad), c1 = Math.cos(lat * rad);
  let best = null, bestCos = -2;
  for (const s of stations()) {{
    if (skip?.has(s.icao)) continue;
    const cos = s1 * Math.sin(s.lat * rad) + c1 * Math.cos(s.lat * rad) * Math.cos((s.lon - lon) * rad);
    if (cos > bestCos) {{ bestCos = cos; best = s; }}
  }}
  return best && {{ ...best, km: 6371.0088 * Math.acos(Math.min(1, bestCos)) }};
}}
/** A station by its ICAO id, or null. */
export function stationById(icao) {{
  return stations().find((s) => s.icao === icao) ?? null;
}}
""")
print(len(rows), "stations,", len(text), "characters")
