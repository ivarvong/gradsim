"""The country's roads, one file a 0.25 degree cell (web/lab/hero/data/made.js draws them into the ground about the aircraft), from the
roads of The National Map (USGS National Transportation Dataset, public domain; its lines are the Census Bureau's TIGER/Line).

  python3 -I bake/country_roads.py <out dir> --cells cells.json --states <TRAN_<State>_State_Shape.zip> [...]

The zips are https://prd-tnm.s3.amazonaws.com/StagedProducts/Tran/Shape/. A cell on a state's border has both states' roads.

<row>_<column>.roads.gz, unpacked: the byte 1; then for each KIND in turn its lines, each a varint count of points, the first point and the
differences to the next as zigzag varints, x then y, in sixteenths of an arc second from the cell's south-west corner; a count of 0 ends a
kind. Lines are cut at the cell's edge and thinned to TOLERANCE.
"""
import argparse, json, math, os, re, struct, sys, zipfile
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from country import packed_as_one

PER, UNITS, TOLERANCE = 4, 900 * 16, 3.0      # cells a degree; units along a cell; metres
# By the data's functional class (TNMFRC): 1 controlled access and 5 ramps; 2 highways; 3 connecting roads; 4 local roads. Ferries, tunnels, tracks and the unknown are left out.
KIND = {1: 0, 2: 1, 3: 2, 4: 3, 5: 2}


def parts_of(path):
    """A big state's roads are in several files."""
    names = [n for n in zipfile.ZipFile(path).namelist() if re.search(r"Trans_RoadSegment(_\d+)?\.dbf$", n)]
    if not names: raise ValueError(f"{path} has no roads")
    return names


def read_zip(path, name):
    """Every road's kind, box and points: (kind [n], box [n, 4], offsets [n], the .shp's bytes)."""
    z = zipfile.ZipFile(path)
    d = z.read(name); n, head, rec = struct.unpack("<IHH", d[4:12]); at, where = 1, {}
    for k in range(32, head - 1, 32): where[d[k:k + 11].split(b"\0")[0].decode()] = (at, d[k + 16]); at += d[k + 16]
    a, w = where["tnmfrc"]; text = np.frombuffer(d, np.uint8, n * rec, head).reshape(n, rec)[:, a:a + w]; del d
    digits = np.where((text >= 48) & (text <= 57), text - 48, 0).astype(np.int64); cls = np.zeros(n, np.int64)
    for c in range(w): cls = np.where((text[:, c] >= 48) & (text[:, c] <= 57), cls * 10 + digits[:, c], cls)
    shp = z.read(name[:-4] + ".shp"); shx = np.frombuffer(z.read(name[:-4] + ".shx"), ">i4", offset=100).reshape(-1, 2)
    off = shx[:, 0].astype(np.int64) * 2 + 8; whole = shx[:, 1] > 24; raw = np.frombuffer(shp, np.uint8)
    box = np.zeros((n, 4)); box[whole] = raw[off[whole, None] + 4 + np.arange(32)].copy().view("<f8")
    return np.where(whole, [KIND.get(int(c), -1) for c in cls], -1), box, off, shp


def thin(p, tolerance):
    """Douglas and Peucker on points in metres: which stay."""
    keep = np.zeros(len(p), bool); keep[[0, -1]] = True; todo = [(0, len(p) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2: continue
        d, q = p[b] - p[a], p[a + 1:b] - p[a]; l = math.hypot(*d)
        far = np.abs(q[:, 0] * d[1] - q[:, 1] * d[0]) / l if l > 1e-6 else np.hypot(q[:, 0], q[:, 1])
        k = int(far.argmax())
        if far[k] > tolerance: keep[a + 1 + k] = True; todo += [(a, a + 1 + k), (a + 1 + k, b)]
    return keep


def cut(p):
    """A line of (lon, lat) cut where it crosses from cell to cell: [((row, column), points)]."""
    c = np.floor(p * PER).astype(int)
    if (c == c[0]).all(): return [((c[0, 1], c[0, 0]), p)]
    out, run = [], [p[0]]
    for a, b in zip(p[:-1], p[1:]):
        ts = {0., 1.}
        for k in (0, 1):
            lo, hi = sorted((a[k] * PER, b[k] * PER))
            for g in range(math.floor(lo) + 1, math.ceil(hi)): ts.add((g / PER - a[k]) / (b[k] - a[k]))
        ts = sorted(ts)
        for s, t in zip(ts[:-1], ts[1:]):
            m = np.floor((a + (b - a) * (s + t) / 2) * PER).astype(int); here = (m[1], m[0])
            if out and out[-1][0] == here and out[-1][1] is run: run.append(a + (b - a) * t)
            else: run = [a + (b - a) * s, a + (b - a) * t]; out.append((here, run))
    return [(k, np.array(r)) for k, r in out]


def varints(v, out):
    for x in v:
        while x > 127: out.append(x & 127 | 128); x >>= 7
        out.append(x)


def pack(lines):
    """{kind: [integer points]} -> bytes."""
    out = bytearray([1])
    for k in range(4):
        for p in lines.get(k, []):
            varints([len(p)], out); d = np.diff(p, axis=0, prepend=0).ravel(); varints((np.where(d < 0, -2 * d - 1, 2 * d)).tolist(), out)
        out.append(0)
    return packed_as_one(bytes(out))


def state(job):
    path, name, cells = job; want = {tuple(c) for c in cells}; kind, box, off, shp = read_zip(path, name); out = {}
    lo, hi = np.floor(box[:, :2] * PER).astype(int), np.floor(box[:, 2:] * PER).astype(int)
    r = [c[0] for c in want]; c = [c[1] for c in want]; near = (kind >= 0) & (hi[:, 1] >= min(r)) & (lo[:, 1] <= max(r)) & (hi[:, 0] >= min(c)) & (lo[:, 0] <= max(c))
    for i in np.flatnonzero(near):
        if not any((y, x) in want for y in range(lo[i, 1], hi[i, 1] + 1) for x in range(lo[i, 0], hi[i, 0] + 1)): continue
        o = int(off[i]); parts, points = struct.unpack_from("<ii", shp, o + 36); starts = [*struct.unpack_from(f"<{parts}i", shp, o + 44), points]
        xy = np.frombuffer(shp, "<f8", points * 2, o + 44 + 4 * parts).reshape(-1, 2)
        for a, b in zip(starts[:-1], starts[1:]):
            for cell, p in cut(xy[a:b]) if b - a > 1 else []:
                if cell not in want: continue
                q = (p * PER - [cell[1], cell[0]]); m = np.array([111320 / PER * math.cos(math.radians((cell[0] + .5) / PER)), 111320 / PER])
                q = np.rint(np.clip(q[thin(q * m, TOLERANCE)], 0, 1) * UNITS).astype(int); q = q[np.r_[True, (np.diff(q, axis=0) != 0).any(1)]]
                if len(q) > 1: out.setdefault(cell, {}).setdefault(int(kind[i]), []).append(q)
    return f"{os.path.basename(path)} {name}", out


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("out"); p.add_argument("--cells", required=True); p.add_argument("--states", nargs="+", required=True); p.add_argument("--jobs", type=int, default=3); a = p.parse_args()
    from multiprocessing import Pool
    os.makedirs(a.out, exist_ok=True); cells, every, total = [tuple(c) for c in json.load(open(a.cells))], {}, 0
    with Pool(a.jobs) as pool:
        for name, got in pool.imap_unordered(state, [(s, n, cells) for s in a.states for n in parts_of(s)]):
            print(name, len(got), "cells", flush=True)
            for cell, lines in got.items():
                for k, l in lines.items(): every.setdefault(cell, {}).setdefault(k, []).extend(l)
    for cell, lines in every.items():
        # In the order of their corners, and two of one corner by all their points: the same cell is the same bytes whichever state came first, and neighbours are near each other.
        b = pack({k: sorted(l, key=lambda q: (q[0][1] // 900, q[0][0], q[0][1], len(q), q.ravel().tolist())) for k, l in lines.items()}); total += len(b)
        open(os.path.join(a.out, f"{cell[0]}_{cell[1]}.roads.gz"), "wb").write(b)
    print(f"{len(every)} cells, {total / 1e6:.2f} MB")
