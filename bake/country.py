"""The whole country's physics ground (core/src/country.rs, web/world/country.js): 0.25 degree tiles, posts 1 arc-second
apart, and the index that names them all by their fingerprints.

  python3 -I bake/country.py tiles  <work dir> [--cells cells.json | --box S W N E] [--jobs 10]
  python3 -I bake/country.py index  <work dir> <out dir>          writes country-<root>.simland
  python3 -I bake/country.py publish <work dir> <out dir> --cells cells.json

`tiles` makes <work>/n+ROW_e+COL.simtile, the bytes the core reads (SIMTILE1, as bake/bake.py makes a region's), and
skips what is there, so a stopped bake goes on where it was. `index` writes SIMLAND1 over what was made: a cell of a
3DEP tile that has not been made yet is listed with fingerprint 0, which no tile has, so a flight stops at it and says so
("the ground here is not loaded") and never takes it for sea. `publish` packs tiles for the page.

Sources: USGS 3DEP 1/3 arc-second DEM, averaged to 1" posts (bake/bake.py's way). Geoid: with --geoid18 FILE, NOAA
GEOID18, as the regions have; without, the EGM2008 lattice the continental tile carries (web/world/conus) moved to GEOID18
where a region's tile carries that (they differ by up to a metre), which is a few decimetres off elsewhere. Only the height above the ellipsoid moves with that choice: heights above sea level do not.

A packed tile (`<row>_<column>-<fingerprint>.land.gz`): the 208 header bytes and the 8 fingerprint bytes as they are, the
heights as the difference from the post west plus the post south less the post south-west, zigzag, low bytes then high
bytes, all of it gzip. It is about a quarter of the raw tile and unpacks to the same bytes.
"""
import argparse, ctypes, glob, gzip, json, math, os, re, struct, subprocess, sys, tempfile, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
PER_DEGREE, N, STEP, LATTICE = 4, 901, 1 / 3600, 6
URL = "/vsicurl/https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/{t}/USGS_13_{t}.tif"
LISTING = "https://prd-tnm.s3.amazonaws.com/?list-type=2&delimiter=/&prefix=StagedProducts/Elevation/13/TIFF/current/"
HEAD = 64 + 4 * LATTICE * LATTICE


def fnv1a(data, _lib=[]):
    """FNV-1a 64. Python alone takes a second a tile, so a few lines of C do it where there is a compiler."""
    if not _lib:
        try:
            so = os.path.join(tempfile.mkdtemp(), "fnv.so")
            subprocess.run(["cc", "-O2", "-shared", "-fPIC", "-x", "c", "-", "-o", so], check=True, input=b"#include <stdint.h>\n#include <stddef.h>\n"
                           b"uint64_t f(const uint8_t*b,size_t n){uint64_t h=0xcbf29ce484222325ull;for(size_t i=0;i<n;i++)h=(h^b[i])*0x100000001b3ull;return h;}")
            f = ctypes.CDLL(so).f; f.restype = ctypes.c_uint64; f.argtypes = [ctypes.c_char_p, ctypes.c_size_t]; _lib.append(f)
        except Exception:
            _lib.append(None)
    if _lib[0]: return _lib[0](data, len(data))
    h = 0xCBF29CE484222325
    for b in data: h = ((h ^ b) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return h


def continental_lattice():
    """The geoid lattice of the continental physics tile: (south, west, row step, column step, heights)."""
    b = open(glob.glob(os.path.join(HERE, "..", "web", "world", "conus", "conus-180s-*.simtile.bin"))[0], "rb").read()
    rows, cols = struct.unpack("<II", b[8:16]); south, west, step = struct.unpack("<3d", b[16:40]); r, c = struct.unpack("<II", b[56:64])
    return south, west, step * (rows - 1) / (r - 1), step * (cols - 1) / (c - 1), np.frombuffer(b[64:64 + 4 * r * c], "<f4").reshape(r, c)


def geoid_from(path):
    if path:
        import rasterio
        from rasterio.windows import Window
        def sample(lats, lons):
            with rasterio.open(path) as g:
                a = g.read(1); inv = ~g.transform; out = np.empty((len(lats), len(lons)))
                for i, la in enumerate(lats):
                    for j, lo in enumerate(lons):
                        x, y = inv * (lo if g.bounds.left < 0 else lo + 360, la); x -= .5; y -= .5
                        c, r = int(math.floor(x)), int(math.floor(y)); u, v = x - c, y - r
                        out[i, j] = (a[r, c] * (1 - u) + a[r, c + 1] * u) * (1 - v) + (a[r + 1, c] * (1 - u) + a[r + 1, c + 1] * u) * v
            return out
        return sample
    south, west, dy, dx, G = continental_lattice()
    def egm(lats, lons):
        y, x = (np.asarray(lats) - south) / dy, (np.asarray(lons) - west) / dx
        i, j = np.clip(np.floor(y).astype(int), 0, G.shape[0] - 2), np.clip(np.floor(x).astype(int), 0, G.shape[1] - 2)
        v, u = (y - i)[:, None], (x - j)[None, :]; I, J = i[:, None], j[None, :]
        return (G[I, J] * (1 - u) + G[I, J + 1] * u) * (1 - v) + (G[I + 1, J] * (1 - u) + G[I + 1, J + 1] * u) * v
    # Every region's own tile carries GEOID18: there the country has exactly that, so that a runway drawn from the region's
    # tile and the wheels on the country's are the same ground. Away from them the difference at each region's nearest
    # edge, weighted by the distance to it (-2).
    known = []
    for f in glob.glob(os.path.join(HERE, "..", "web", "world", "**", "*1s-*.simtile.bin"), recursive=True):
        b = open(f, "rb").read(64 + 4 * 64); n, m = struct.unpack("<II", b[8:16]); s, w, st = struct.unpack("<3d", b[16:40]); r, c = struct.unpack("<II", b[56:64])
        la, lo = np.linspace(s, s + st * (n - 1), r), np.linspace(w, w + st * (m - 1), c)
        known.append((la, lo, np.frombuffer(b[64:64 + 4 * r * c], "<f4").reshape(r, c) - egm(la, lo)))
    def sample(lats, lons):
        out = egm(lats, lons)
        for i, la in enumerate(lats):
            for j, lo in enumerate(lons):
                total = weight = 0.
                for y, x, d in known:
                    a, b = min(max(la, y[0]), y[-1]), min(max(lo, x[0]), x[-1])
                    v, u = (a - y[0]) / (y[1] - y[0]), (b - x[0]) / (x[1] - x[0]); r, c = min(int(v + 1e-6), len(y) - 2), min(int(u + 1e-6), len(x) - 2); v -= r; u -= c
                    here = (d[r, c] * (1 - u) + d[r, c + 1] * u) * (1 - v) + (d[r + 1, c] * (1 - u) + d[r + 1, c + 1] * u) * v
                    k = 1 / (1e-12 + ((la - a) ** 2 + ((lo - b) * math.cos(la * math.pi / 180)) ** 2)); total += k * here; weight += k
                out[i, j] += total / weight
        return out
    return sample


def tile(row, column, geoid):
    """One tile's bytes, and how many of its posts 3DEP has no height for (they are sea)."""
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject
    south, west = row / PER_DEGREE, column / PER_DEGREE
    heights, to = np.full((N, N), np.nan), from_origin(west - STEP / 2, south + (N - .5) * STEP, STEP, STEP)
    lat0, lon0 = math.floor(south), math.floor(west)
    # A cell at a 1 degree tile's edge has its last posts half inside the next one.
    near = [(a, b) for a in (0, 1, -1) for b in (0, 1, -1)]
    for a, b in near:
        t = f"n{lat0 + a + 1:02d}w{-(lon0 + b):03d}"
        for attempt in range(5):
            try:
                with rasterio.open(URL.format(t=t)) as src:
                    part = np.full((N, N), np.nan)
                    reproject(rasterio.band(src, 1), part, dst_transform=to, dst_crs=src.crs, dst_nodata=np.nan, resampling=Resampling.average)
                    heights = np.where(np.isnan(heights), part, heights)
                break
            except rasterio.errors.RasterioIOError as e:
                if "404" in str(e) or "does not exist" in str(e): break
                if attempt == 4: raise
                time.sleep(1 + attempt)
        if not np.isnan(heights).any(): break
    empty = int(np.isnan(heights).sum()); heights = np.nan_to_num(heights, nan=0.)[::-1]
    edge = [np.linspace(c, c + (N - 1) * STEP, LATTICE) for c in (south, west)]
    lattice = geoid(*edge).astype("<f4"); g = lattice.astype(float)
    f = np.linspace(0, LATTICE - 1, N); i = np.clip(np.floor(f).astype(int), 0, LATTICE - 2); u = f - i
    across = g[:, i] * (1 - u) + g[:, i + 1] * u
    raw = np.round((heights + across[i] * (1 - u)[:, None] + across[i + 1] * u[:, None] + 500) / .1)
    if raw.min() < 0 or raw.max() > 65535: raise SystemExit(f"{row},{column}: heights outside the tile's range")
    body = b"SIMTILE1" + struct.pack("<II", N, N) + struct.pack("<5d", south, west, STEP, .1, -500.) + struct.pack("<II", LATTICE, LATTICE) + lattice.tobytes() + raw.astype("<u2").tobytes()
    return body + struct.pack("<Q", fnv1a(body)), empty


def packed_as_one(b):
    """gzip, the same bytes from every Python: what made it is a byte of the header, 3 to Python 3.12 and 255 to 3.13, and a file is named by its bytes."""
    z = bytearray(gzip.compress(b, 9, mtime=0)); z[8:10] = b"\x02\xff"
    return bytes(z)


def pack(raw):
    a = np.frombuffer(raw[HEAD:-8], "<u2").reshape(N, N).astype(np.int32); p = np.zeros_like(a)
    p[1:, 1:] = a[:-1, 1:] + a[1:, :-1] - a[:-1, :-1]; p[0, 1:] = a[0, :-1]; p[1:, 0] = a[:-1, 0]
    d = (a - p + 32768 & 65535) - 32768; z = (d << 1) ^ (d >> 31)   # differences wrap in 16 bits, as the page's sums do: a first post above 9,100 ft is more than 32,767
    if ((d.cumsum(0).cumsum(1) - a) & 65535).any(): raise SystemExit("a packed tile does not unpack to itself")
    return packed_as_one(raw[:HEAD] + raw[-8:] + (z & 255).astype(np.uint8).tobytes() + (z >> 8).astype(np.uint8).tobytes())


name = lambda row, column: f"n{row:+04d}e{column:+05d}.simtile"
packed = lambda row, column, fingerprint: f"{row}_{column}-{fingerprint:016x}.land.gz"
fingerprint_of = lambda path: struct.unpack("<Q", open(path, "rb").read()[-8:])[0]


def _one(job):
    row, column, work, geoid18 = job
    path = os.path.join(work, name(row, column))
    if not os.path.exists(path):
        for k, v in {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "GDAL_HTTP_MAX_RETRY": "5", "GDAL_HTTP_RETRY_DELAY": "1"}.items(): os.environ.setdefault(k, v)
        data, _ = tile(row, column, geoid_from(geoid18))
        open(path + ".part", "wb").write(data); os.replace(path + ".part", path)


def dem_tiles():
    """The 1 degree tiles 3DEP has over the lower 48, by name."""
    import urllib.parse, urllib.request
    out, token = [], None
    while True:
        x = urllib.request.urlopen(LISTING + (f"&continuation-token={urllib.parse.quote(token, safe='')}" if token else "")).read().decode()
        out += re.findall(r"current/n(\d\d)w(\d\d\d)/", x); m = re.search(r"<NextContinuationToken>(.*?)<", x)
        if not m: break
        token = m[1]
    return sorted({(int(a) - 1, -int(b)) for a, b in out if 25 <= int(a) <= 50 and 66 <= int(b) <= 125})


def index(work, out):
    cells = {(la * PER_DEGREE + i, lo * PER_DEGREE + j): 0 for la, lo in dem_tiles() for i in range(PER_DEGREE) for j in range(PER_DEGREE)}
    made = 0
    for path in glob.glob(os.path.join(work, "n*.simtile")):
        m = re.match(r"n([+-]\d+)e([+-]\d+)\.simtile$", os.path.basename(path)); cells[int(m[1]), int(m[2])] = fingerprint_of(path); made += 1
    south, west, dy, dx, G = continental_lattice()
    # The lattice's rows and columns are 3 degrees or so apart and not equally: sample it on a square one.
    step, rows, cols = 1., 26, 60
    lattice = geoid_from(None)(np.arange(rows) * step + 24.5, np.arange(cols) * step - 125.).astype("<f4")
    body = b"SIMLAND1" + struct.pack("<II", PER_DEGREE, len(cells)) + struct.pack("<3d", 24.5, -125., step) + struct.pack("<II", rows, cols) + lattice.tobytes()
    body += b"".join(struct.pack("<hhQ", r, c, f) for (r, c), f in sorted(cells.items()))
    root = fnv1a(body)
    os.makedirs(out, exist_ok=True); path = os.path.join(out, f"country-{root:016x}.simland")
    open(path, "wb").write(body + struct.pack("<Q", root))   # its name goes into web/files.js COUNTRY; the old file stays
    print(f"{path}: {len(cells)} cells, {made} made, root {root:016x}")


def publish(work, out, cells):
    os.makedirs(out, exist_ok=True); size = 0
    for r, c in cells:
        raw = open(os.path.join(work, name(r, c)), "rb").read(); data = pack(raw); size += len(data)
        open(os.path.join(out, packed(r, c, struct.unpack("<Q", raw[-8:])[0])), "wb").write(data)
    print(f"{len(cells)} tiles, {size / 1e6:.1f} MB packed")


if __name__ == "__main__":
    p = argparse.ArgumentParser(); s = p.add_subparsers(dest="what", required=True)
    t = s.add_parser("tiles"); t.add_argument("work"); t.add_argument("--cells"); t.add_argument("--box", type=float, nargs=4); t.add_argument("--jobs", type=int, default=10); t.add_argument("--geoid18")
    i = s.add_parser("index"); i.add_argument("work"); i.add_argument("out")
    q = s.add_parser("publish"); q.add_argument("work"); q.add_argument("out"); q.add_argument("--cells", required=True)
    a = p.parse_args()
    if a.what == "index": index(a.work, a.out)
    elif a.what == "publish": publish(a.work, a.out, json.load(open(a.cells)))
    else:
        from multiprocessing import Pool
        os.makedirs(a.work, exist_ok=True)
        if a.cells: cells = json.load(open(a.cells))
        else:
            S, W, N_, E = a.box or (24, -125, 50, -66)
            have = set(dem_tiles())
            cells = [(r, c) for r in range(math.floor(S * 4), math.ceil(N_ * 4)) for c in range(math.floor(W * 4), math.ceil(E * 4)) if (r // 4, c // 4) in have]
        with Pool(a.jobs) as pool:
            for k, _ in enumerate(pool.imap_unordered(_one, [(r, c, a.work, a.geoid18) for r, c in cells]), 1):
                if k % 100 == 0: print(k, "of", len(cells), flush=True)
