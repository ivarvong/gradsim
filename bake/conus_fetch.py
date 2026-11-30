"""Fetch stage of the continental base (bake/pipeline.py conus): every source by its official URL, cached once.

Sources and their terms (quoted in bake/conus.py SOURCES and in web/world/conus/world.json):
  - NOAA NCEI ETOPO 2022 v1 (15 and 30 arc-second surface elevation, EGM2008 heights; and the EGM2008 geoid grid),
    GeoTIFFs at www.ngdc.noaa.gov, read by HTTP range request (GDAL /vsicurl/) for the window only.
  - NASA Earth Observatory Blue Marble: Next Generation, "base map" (no shading or bathymetry) monthly composites of
    2004, 500 m tiles A1 and B1 (180 W to 0, equator to 90 N) and the 8 km global image, from assets.science.nasa.gov
    (the collection's own download links on science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/).
  - NASA GIBS (gibs.earthdata.nasa.gov) WMTS, EPSG:4326 "best": VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance
    (Black Marble VNP46A2, paletted PNG with GIBS's published colour map to radiance) and MODIS_Water_Mask (MOD44W).
Run: python3 -I bake/conus_fetch.py [what ...]   (what: etopo bmng night water; default all)
"""
import concurrent.futures, importlib.util, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod
cache = _load("cache")
tiles = _load("tiles")

# The base's extent: the conterminous US (24.5-49.4 N, 66.9-124.8 W) and 570 km beyond (the horizon from 85,000 ft),
# rounded out to whole level-5 tiles (5.625 degrees): 16.875-56.25 N, 135-56.25 W.
EXTENT = {"south": 16.875, "west": -135.0, "north": 56.25, "east": -56.25}

MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
BMNG = "https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/{name}/world.2004{mm:02d}.3x{size}.jpg"
ETOPO = "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/{res}/{res}_{kind}_gtif/ETOPO_2022_v1_{res}_{tile}_{kind}.tif"
GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/{layer}/default/{time}{matrix}/{z}/{row}/{col}.png"
GIBS_COLORMAP = "https://gibs.earthdata.nasa.gov/colormaps/v1.3/{name}.xml"
NIGHT_LAYER = "VIIRS_SNPP_GapFilled_BRDF_Corrected_DayNightBand_Radiance"
NIGHT_DATES = ["2025-11-12", "2025-11-19", "2025-11-26", "2025-12-03", "2025-12-10"]   # median of five weeks, CHOSEN
WATER_LAYER = "MODIS_Water_Mask"


def bmng(months=range(1, 13)):
    out = {}
    for mm in months:
        name = MONTHS[mm - 1]
        for part, size in (("A1", "21600x21600.A1"), ("B1", "21600x21600.B1"), ("global8km", "5400x2700")):
            url = BMNG.format(name=name, mm=mm, size=size)
            out[(mm, part)] = cache.fetch(url, f"conus/bmng/{os.path.basename(url)}")
    return out


def gibs_tiles(layer, matrix, z, deg, time=None):
    """The GIBS WMTS tiles (512 px, `deg` degrees a tile) of level z covering the extent; paths by (row, col)."""
    rows = range(int((90 - EXTENT["north"]) // deg), int(-(-(90 - EXTENT["south"]) // deg)))
    cols = range(int((EXTENT["west"] + 180) // deg), int(-(-(EXTENT["east"] + 180) // deg)))
    jobs = {}
    for r in rows:
        for c in cols:
            url = GIBS.format(layer=layer, time=(time + "/") if time else "", matrix=matrix, z=z, row=r, col=c)
            jobs[(r, c)] = (url, f"conus/gibs/{layer}/{time or 'static'}/{z}-{r}-{c}.png")
    out = {}
    with concurrent.futures.ThreadPoolExecutor(4) as ex:
        futs = {ex.submit(cache.fetch, url, name, quiet=True): rc for rc, (url, name) in jobs.items()}
        for f in concurrent.futures.as_completed(futs):
            out[futs[f]] = f.result()
    return out


def night():
    cmap = cache.fetch(GIBS_COLORMAP.format(name="VIIRS_DayNightBand_At_Sensor_Radiance"), "conus/gibs/VIIRS_DayNightBand_At_Sensor_Radiance.xml")
    return cmap, {d: gibs_tiles(NIGHT_LAYER, "500m", 7, 2.25, d) for d in NIGHT_DATES}


def water():
    cmap = cache.fetch(GIBS_COLORMAP.format(name=WATER_LAYER), f"conus/gibs/{WATER_LAYER}.xml")
    return cmap, gibs_tiles(WATER_LAYER, "250m", 8, 1.125)


def etopo_urls():
    return {"surface30": ETOPO.format(res="30s", kind="surface_elev", tile="N90W180").replace("_surface_elev.tif", "_surface.tif"),
            "geoid30": ETOPO.format(res="30s", kind="geoid", tile="N90W180"),
            "surface60": ETOPO.format(res="60s", kind="surface_elev", tile="N90W180").replace("_surface_elev.tif", "_surface.tif")}


if __name__ == "__main__":
    what = sys.argv[1:] or ["bmng", "night", "water"]
    if "bmng" in what: bmng()
    if "night" in what: night()
    if "water" in what: water()
    print("refused:", cache.REFUSED)
