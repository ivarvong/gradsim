"""Aircraft assets: a mesh per aircraft in a compact, content-fingerprinted runtime format, with levels of detail,
per-vertex ambient occlusion and separately moving parts, plus a manifest that records sources, terms and the
dimensions checked.

Sources. NASA 3D Resources (github.com/nasa/NASA-3D-Resources at 11ebb4ee, and the 375 entries of
science.nasa.gov/3d-resources/, both checked on 28 November 2026) has no SR-71 and no Cessna 172. The SR-71 is the WebGPU
renderer's (web/lab/hero/aircraft/sr71/): its lines, measured from photographs of 61-7976 and checked against published
dimensions (docs/sr71-photogrammetry.md), are built in code by node (bake/sr71-mesh.mjs) and thinned here, so both renderers
draw one airplane.
  - Dimensions checked: SR-71A-1 Flight Manual (USAF, 31 Oct 1989, declassified; archive.org item
    0003756-lockheed-sr-71-03, "Public Domain Mark 1.0"), section I, "Dimensions": length (overall) 107.4 ft,
    height (to top of rudders) 18.5 ft, wing span 55.6 ft, wing area (reference) 1605 sq ft, tread (MLG middle wheel
    centerlines) 16.67 ft.
The importer (`read_glb`) is for authored assets when one exists: it reads glTF 2.0 binary (positions, normals,
indices, node transforms) with this file's own code; `--import x.glb` reports what a file holds. It was exercised on
NASA's X-57 and Global Hawk models (not shipped).

Method (each step CHOSEN where not cited):
  1. Geometry: bake/sr71-mesh.mjs's mesh, welded.
  2. Levels of detail by edge collapse with quadric error metrics (Garland and Heckbert 1997, "Surface Simplification
     Using Quadric Error Metrics"), never across a part or material boundary; an open boundary (a window's edge, a cut) may
     slide along itself, held to its line by planes set across it, as in the paper's section 6.
  3. Normals per level: area-weighted, split where faces meet at more than 35 degrees (chines and edges stay sharp).
  4. Ambient occlusion per vertex: the share of the cosine-weighted hemisphere above it not blocked by the airframe,
     from 128 directions (a Fibonacci sphere), each an orthographic height map of 400,000 area-weighted surface samples
     at 4.4 cm; gear down, chute stowed (the state seen closest). The ground is not an occluder (it is dynamic).
  5. Format SIMACM1 (little-endian): "SIMACM1\\0", u32 header bytes, header JSON, padding to 4, then per level a vertex
     block (12 bytes a vertex: i16 x 3 position normalised to the header's box, i8 x 2 octahedral normal (Cigolle et al.
     2014), u8 occlusion, u8 material, u8 part, u8 0) and a u16 index block. Body axes: x forward, y right, z down,
     metres from the centre of gravity (the header's `cg_station`).
Run: python3 -I bake/aircraft.py web/aircraft            (writes sr71-<sha12>.simacm.bin, c172-ao-<sha12>.bin, aircraft.json)
     python3 -I bake/aircraft.py --import file.glb       (reads an authored model and reports it)
"""
import hashlib, heapq, json, math, os, struct, sys
import numpy as np

FT = 0.3048
# Published (SR-71A-1, section I, "Dimensions").
PUBLISHED = {"length_m": 107.4 * FT, "span_m": 55.6 * FT, "height_m": 18.5 * FT, "tread_m": 16.67 * FT, "wing_area_m2": 1605 * FT * FT}
CONTACT_Z = 1.9                            # the drawn wheels under the origin (web/camera.js SR71_CONTACT_Z)


def sr71(detail=0.05):
    """bake/sr71-mesh.mjs's mesh, turned to X aft, Y right, Z up about the same origin: (header, V, mat, part, F)."""
    import subprocess, tempfile
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "mesh.bin")
        subprocess.run(["node", "bake/sr71-mesh.mjs", path, str(detail)], cwd=root, check=True, stdout=subprocess.DEVNULL)
        data = open(path, "rb").read()
    n = struct.unpack_from("<I", data)[0]; h = json.loads(data[4:4 + n]); at = 4 + n; nv = h["vertices"]
    V = np.frombuffer(data, "<f4", nv * 3, at).reshape(-1, 3).astype(float) * [-1, 1, -1]; at += nv * 12
    mat = np.frombuffer(data, np.uint8, nv, at); part = np.frombuffer(data, np.uint8, nv, at + nv); at += (2 * nv + 3) // 4 * 4
    return h, V, mat, part, np.frombuffer(data, "<u4", h["triangles"] * 3, at).reshape(-1, 3).astype(np.int64)


# ---- Mesh processing ----------------------------------------------------------------------------------------------

def weld(v, mat, part, f, eps=1e-5):
    """Merge coincident vertices with the same material and part; drop degenerate triangles."""
    key = {}
    remap = np.empty(len(v), np.int64)
    out_v, out_m, out_p = [], [], []
    q = np.round(np.asarray(v) / eps).astype(np.int64)
    for i in range(len(v)):
        k = (q[i, 0], q[i, 1], q[i, 2], mat[i], part[i])
        j = key.get(k)
        if j is None:
            j = key[k] = len(out_v); out_v.append(v[i]); out_m.append(mat[i]); out_p.append(part[i])
        remap[i] = j
    F = remap[np.asarray(f)]
    F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])]
    return np.asarray(out_v, float), np.asarray(out_m, np.int64), np.asarray(out_p, np.int64), F


def simplify(V, F, mat, part, target):
    """Edge collapse by quadric error (Garland and Heckbert 1997) to about `target` triangles. An open boundary, or one where
    materials or parts meet, is held to its line by planes set across it along each of its edges; an edge that more than two
    faces share is locked (never moved); a collapse that would flip a face is refused."""
    V = V.copy(); F = F.copy()
    nv = len(V)
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    area = np.linalg.norm(n, axis=1)
    nn = n / np.maximum(area[:, None], 1e-20)
    d = -np.einsum("ij,ij->i", nn, V[F[:, 0]])
    planes = np.concatenate([nn, d[:, None]], 1)
    K = np.einsum("fi,fj->fij", planes, planes) * np.maximum(area, 1e-12)[:, None, None]
    Q = np.zeros((nv, 4, 4))
    for c in range(3): np.add.at(Q, F[:, c], K)
    # Boundary and seam detection.
    edges = {}
    for fi, (a, b, c) in enumerate(F):
        for u, w in ((a, b), (b, c), (c, a)):
            e = (min(u, w), max(u, w)); edges.setdefault(e, []).append(fi)
    locked = np.zeros(nv, bool)
    for (u, w), fs in edges.items():
        if len(fs) > 2: locked[u] = locked[w] = True
        if len(fs) == 1:
            e = V[w] - V[u]; q = np.cross(e, nn[fs[0]]); L = np.linalg.norm(q)
            if L > 1e-12:
                q = np.append(q / L, -np.dot(q / L, V[u])); k = np.outer(q, q) * 20.0 * L * L
                Q[u] += k; Q[w] += k
    vf = [[] for _ in range(nv)]
    for fi, tri in enumerate(F):
        for x in tri: vf[x].append(fi)
    alive = np.ones(len(F), bool)
    version = np.zeros(nv, np.int64)
    removed = np.zeros(nv, bool)

    def cost(a, b):
        if locked[a] and locked[b]: return None
        if mat[a] != mat[b] or part[a] != part[b]: return None
        q = Q[a] + Q[b]
        cands = [V[b]] if locked[b] else [V[a]] if locked[a] else [V[a], V[b], (V[a] + V[b]) / 2]
        best = None
        for p in cands:
            h = np.append(p, 1.0); e = float(h @ q @ h)
            if best is None or e < best[0]: best = (e, p)
        return best
    heap = []
    for (a, b) in edges:
        c = cost(a, b)
        if c: heap.append((c[0], a, b, 0, 0))
    heapq.heapify(heap)
    faces_alive = len(F)
    while faces_alive > target and heap:
        e, a, b, va, vb = heapq.heappop(heap)
        if removed[a] or removed[b] or version[a] != va or version[b] != vb: continue
        c = cost(a, b)
        if c is None: continue
        p = c[1]
        # Keep a; move it to p; refuse flips.
        ok = True
        for x, y in ((a, b), (b, a)):
            for fi in vf[x]:
                if not alive[fi]: continue
                tri = F[fi]
                if y in tri: continue
                old = np.cross(V[tri[1]] - V[tri[0]], V[tri[2]] - V[tri[0]])
                P3 = [p if t == x else V[t] for t in tri]
                new = np.cross(P3[1] - P3[0], P3[2] - P3[0])
                if np.dot(old, new) <= 1e-12 * np.dot(old, old): ok = False; break
            if not ok: break
        if not ok: continue
        V[a] = p; Q[a] = Q[a] + Q[b]; locked[a] = locked[a] or locked[b]; removed[b] = True
        for fi in vf[b]:
            if not alive[fi]: continue
            tri = F[fi]
            if a in tri: alive[fi] = False; faces_alive -= 1; continue
            tri[tri == b] = a; vf[a].append(fi)
        vf[a] = [fi for fi in vf[a] if alive[fi]]
        version[a] += 1
        nbr = set()
        for fi in vf[a]: nbr.update(F[fi].tolist())
        nbr.discard(a)
        for w in nbr:
            c2 = cost(a, w)
            if c2: heapq.heappush(heap, (c2[0], a, w, version[a], version[w]))
    F = F[alive]
    used = np.unique(F)
    remap = -np.ones(nv, np.int64); remap[used] = np.arange(len(used))
    return V[used], remap[F], mat[used], part[used]


def split_normals(V, F, mat, part, crease_deg=35.0):
    """Per-corner normals: area-weighted face normals averaged over faces within the crease angle of each other at a
    vertex; corners whose normals differ get their own vertex. Returns (V, N, mat, part, F)."""
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    fu = fn / np.maximum(np.linalg.norm(fn, axis=1)[:, None], 1e-20)
    cos_c = math.cos(math.radians(crease_deg))
    vf = [[] for _ in range(len(V))]
    for fi, tri in enumerate(F):
        for c, x in enumerate(tri): vf[x].append((fi, c))
    out_v, out_n, out_m, out_p = [], [], [], []
    newF = np.zeros_like(F)
    for x in range(len(V)):
        groups = []                                           # (representative unit normal, accumulated, corners)
        for fi, c in vf[x]:
            for g in groups:
                if np.dot(g[0], fu[fi]) >= cos_c: g[1] += fn[fi]; g[2].append((fi, c)); break
            else: groups.append([fu[fi].copy(), fn[fi].copy(), [(fi, c)]])
        for g in groups:
            nrm = g[1] / max(np.linalg.norm(g[1]), 1e-20)
            k = len(out_v); out_v.append(V[x]); out_n.append(nrm); out_m.append(mat[x]); out_p.append(part[x])
            for fi, c in g[2]: newF[fi, c] = k
    return np.asarray(out_v), np.asarray(out_n), np.asarray(out_m), np.asarray(out_p), newF


def fibonacci(n):
    i = np.arange(n) + 0.5
    z = 1 - 2 * i / n; r = np.sqrt(1 - z * z); t = math.pi * (1 + 5 ** 0.5) * i
    return np.stack([r * np.cos(t), r * np.sin(t), z], 1)


def sample_surface(V, F, count, rng):
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
    pick = rng.choice(len(F), size=count, p=area / area.sum())
    r1, r2 = rng.random(count), rng.random(count)
    s = np.sqrt(r1)
    return a[pick] * (1 - s)[:, None] + b[pick] * (s * (1 - r2))[:, None] + c[pick] * (s * r2)[:, None]


def occlusion(samples, verts, normals, dirs=128, texel=0.044, bias=0.09):
    """Ambient visibility per vertex (1 open, 0 enclosed): cosine-weighted over the directions of its hemisphere, a
    direction blocked when the airframe's surface lies above the vertex along it within the height map's texel."""
    D = fibonacci(dirs)
    centre = samples.mean(0)
    vis = np.zeros(len(verts)); wsum = np.zeros(len(verts))
    pv = verts + normals * 0.03
    for d in D:
        up = np.array([0, 0, 1.0]) if abs(d[2]) < 0.9 else np.array([1.0, 0, 0])
        e1 = np.cross(d, up); e1 /= np.linalg.norm(e1); e2 = np.cross(d, e1)
        def grid(p):
            q = p - centre
            return np.floor(q @ e1 / texel).astype(np.int64), np.floor(q @ e2 / texel).astype(np.int64), q @ d
        gi, gj, h = grid(samples)
        i0, j0 = gi.min() - 2, gj.min() - 2
        W, H = gi.max() - i0 + 3, gj.max() - j0 + 3
        hm = np.full(W * H, -1e9)
        np.maximum.at(hm, (gi - i0) * H + (gj - j0), h)
        hm = hm.reshape(W, H)
        vi, vj, vh = grid(pv)
        vi = np.clip(vi - i0, 0, W - 1); vj = np.clip(vj - j0, 0, H - 1)
        blocked = hm[vi, vj] > vh + bias
        w = np.maximum(normals @ d, 0)
        vis += w * (~blocked); wsum += w
    return vis / np.maximum(wsum, 1e-9)


def transfer_occlusion(level0, Vn, N):
    """A coarser level's occlusion from the finest level's (its simplified vertices can sit slightly inside the finest
    surface, which would darken them): the mean of the 8 nearest finest-level vertices facing within 60 degrees."""
    from scipy.spatial import cKDTree
    B0, N0, ao0 = level0[0], level0[1], level0[2]
    # level0 is stored in body axes; bring this level to body axes too for the query.
    Vb = to_body(Vn); Nb = np.stack([-N[:, 0], N[:, 1], -N[:, 2]], 1)
    d, idx = cKDTree(B0).query(Vb, k=8)
    w = np.maximum(np.einsum("ij,ikj->ik", Nb, N0[idx]) - 0.5, 0) / np.maximum(d, 0.01)
    out = (w * ao0[idx]).sum(1) / np.maximum(w.sum(1), 1e-9)
    return np.where(w.sum(1) > 0, out, ao0[idx[:, 0]])


def octahedral(n):
    """Unit normals to two signed bytes (octahedral mapping, Cigolle et al. 2014)."""
    n = n / np.abs(n).sum(1)[:, None]
    x, y = n[:, 0].copy(), n[:, 1].copy()
    neg = n[:, 2] < 0
    x2 = (1 - np.abs(n[:, 1])) * np.sign(n[:, 0] + (n[:, 0] == 0))
    y2 = (1 - np.abs(n[:, 0])) * np.sign(n[:, 1] + (n[:, 1] == 0))
    x[neg], y[neg] = x2[neg], y2[neg]
    return np.clip(np.round(np.stack([x, y], 1) * 127), -127, 127).astype(np.int8)


def to_body(V):
    """X aft, Y right, Z up to body axes (x forward, y right, z down) about the same origin."""
    return V * [-1, 1, -1]


def measure(V, part, chute, tread):
    """Dimensions of the model as built, gear down, chute stowed."""
    W = V[part != chute]
    return {"length_m": float(W[:, 0].max() - W[:, 0].min()), "span_m": float(W[:, 1].max() - W[:, 1].min()),
            "height_m": float(W[:, 2].max() + CONTACT_Z), "tread_m": tread}


def build(out_dir, lods=(30000, 9000, 2500)):
    rng = np.random.default_rng(71)
    mesh, V, mat, part, F = sr71()
    V, mat, part, F = weld(V, mat, part, F)
    chute, up = mesh["parts"].index("chute"), mesh["parts"].index("gearUp")
    dims = measure(V, part, chute, 2 * mesh["gear"]["main"][1])
    samples = sample_surface(V, F[(part[F[:, 0]] != chute) & (part[F[:, 0]] != up)], 400000, rng)
    levels, blobs = [], []
    for target in lods:
        Vs, Fs, ms, ps = simplify(V, F, mat, part, target) if len(F) > target else (V, F, mat, part)
        Vn, N, mm, pp, Fn = split_normals(Vs, Fs, ms, ps)
        if not levels: ao = occlusion(samples, Vn, N)
        else: ao = transfer_occlusion(levels[0], Vn, N)
        ao[pp == chute] = 1.0
        B = to_body(Vn); Nb = np.stack([-N[:, 0], N[:, 1], -N[:, 2]], 1)
        levels.append((B, Nb, ao, mm, pp, Fn))
    lo = np.min([l[0].min(0) for l in levels], 0); hi = np.max([l[0].max(0) for l in levels], 0)
    centre, half = (lo + hi) / 2, (hi - lo) / 2 * 1.0001
    header = {"format": "SIMACM1", "aircraft": "sr71", "axes": "body: x forward, y right, z down, metres from fuselage station 900 on the centre of gravity's water line",
              "centre": centre.round(6).tolist(), "half": half.round(6).tolist(), "materials": mesh["materials"], "parts": mesh["parts"],
              "gear_contact_body": mesh["gear"], "hinges": mesh["hinges"], "nozzles": mesh["nozzles"],
              "nozzle_radius": mesh["nozzle_radius"], "spike_travel_m": mesh["spike_travel_m"], "levels": []}
    offset = 0
    for B, Nb, ao, mm, pp, Fn in levels:
        q = np.clip(np.round((B - centre) / half * 32767), -32767, 32767).astype("<i2")
        oc = octahedral(Nb)
        vb = bytearray(len(B) * 12)
        arr = np.frombuffer(vb, np.uint8).reshape(-1, 12)
        arr[:, 0:6] = q.view(np.uint8).reshape(-1, 6)
        arr[:, 6:8] = oc.view(np.uint8)
        arr[:, 8] = np.clip(np.round(ao * 255), 0, 255); arr[:, 9] = mm; arr[:, 10] = pp
        ib = Fn.astype("<u2").tobytes()
        if len(B) > 65535: raise SystemExit("a level has more than 65535 vertices")
        header["levels"].append({"vertices": len(B), "triangles": len(Fn), "vertexOffset": offset, "indexOffset": offset + len(vb),
                                 "meanOcclusion": round(float(ao.mean()), 3)})
        blobs.append(bytes(vb) + ib + b"\0" * ((-len(ib)) % 4))
        offset += len(vb) + len(ib) + ((-len(ib)) % 4)
    hj = json.dumps(header, separators=(",", ":")).encode()
    hj += b" " * ((-(len(hj) + 12)) % 4)
    data = b"SIMACM1\0" + struct.pack("<I", len(hj)) + hj + b"".join(blobs)
    sha = hashlib.sha256(data).hexdigest()
    name = f"sr71-{sha[:12]}.simacm.bin"
    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if old.startswith("sr71-") and old.endswith(".simacm.bin") and old != name: os.remove(os.path.join(out_dir, old))
    open(os.path.join(out_dir, name), "wb").write(data)
    err = {k: round(dims[k] - PUBLISHED[k], 3) for k in ("length_m", "span_m", "height_m")}
    manifest = {
        "format": 1,
        "sr71": {"file": name, "sha256": sha, "bytes": len(data), "levels": header["levels"],
                 "built": "in code (bake/sr71-mesh.mjs from web/lab/hero/aircraft/sr71/): measured from photographs of 61-7976 (docs/sr71-photogrammetry.md)",
                 "sources": [
                     {"what": "dimensions", "source": "SR-71A-1 Flight Manual, section I 'Dimensions' (USAF, 31 Oct 1989, declassified)",
                      "where": "https://archive.org/details/0003756-lockheed-sr-71-03", "terms": "Public Domain Mark 1.0 (archive.org item metadata); a work of the U.S. Government"},
                     {"what": "shape and stations", "source": "measurements of photographs of SR-71A 61-7976, National Museum of the US Air Force (no pixel of them is stored)",
                      "where": "docs/sr71-photogrammetry.md", "terms": "each photograph's licence is listed there"},
                     {"what": "panel layout", "source": "SR-71A-1 Flight Manual Figure 1-12 'Center instrument panel - forward cockpit' and Figure 1-13 'Instrument side panels'",
                      "where": "https://archive.org/details/0003756-lockheed-sr-71-03", "terms": "as above"}],
                 "published": {k: round(v, 3) for k, v in PUBLISHED.items()}, "measured": {k: round(v, 3) for k, v in dims.items()},
                 "error_m": err},
    }
    old = os.path.join(out_dir, "aircraft.json")
    if os.path.exists(old):
        prev = json.load(open(old)); prev.update(manifest); manifest = prev
    json.dump(manifest, open(old, "w"), indent=1)
    print(f"{name}: {len(data)} bytes; " + "; ".join(f"level {i}: {l['vertices']} vertices, {l['triangles']} triangles, mean occlusion {l['meanOcclusion']}" for i, l in enumerate(header["levels"])))
    print("dimensions as built (m):", {k: round(v, 3) for k, v in dims.items()}, "against published:", {k: round(v, 3) for k, v in PUBLISHED.items()}, "error:", err)
    return manifest


# ---- The Cessna's per-vertex occlusion ----------------------------------------------------------------------------

def c172_occlusion(out_dir):
    """The Cessna stays built in code (layers/aircraft.js c172Mesh: NASA 3D Resources has no 172), but its ambient
    occlusion is baked here with the same method as the SR-71's: the mesh is taken from that function (node, read as
    JSON), and the result is one byte per vertex, with the vertex count and the SHA-256 of the positions so the page
    can tell when the mesh no longer matches (it then draws without occlusion)."""
    import subprocess
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    js = ("import { c172Mesh } from './web/layers/aircraft.js'; import { createHash } from 'node:crypto';"
          "const m = c172Mesh(); const pos = new Float32Array(m.vertices.length / 11 * 3);"
          "for (let i = 0; i < pos.length / 3; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = m.vertices[i * 11 + k];"
          "const nrm = []; for (let i = 0; i < pos.length / 3; i++) nrm.push(m.vertices[i * 11 + 3], m.vertices[i * 11 + 4], m.vertices[i * 11 + 5]);"
          "process.stdout.write(JSON.stringify({ pos: [...pos], nrm, idx: [...m.indices], parts: Array.from({ length: pos.length / 3 }, (_, i) => m.vertices[i * 11 + 10]),"
          " mats: Array.from({ length: pos.length / 3 }, (_, i) => m.vertices[i * 11 + 9]), sha: createHash('sha256').update(Buffer.from(pos.buffer)).digest('hex') }));")
    out = subprocess.run(["node", "--input-type=module", "-e", js], cwd=root, capture_output=True, text=True, check=True).stdout
    d = json.loads(out)
    V = np.array(d["pos"], float).reshape(-1, 3); N = np.array(d["nrm"], float).reshape(-1, 3); F = np.array(d["idx"]).reshape(-1, 3)
    N = N / np.maximum(np.linalg.norm(N, axis=1)[:, None], 1e-9)
    # Body axes here (z down): the method's "up" is irrelevant; the cabin's own panel (material 3) is lit separately.
    samples = sample_surface(V, F, 200000, np.random.default_rng(172))
    ao = occlusion(samples, V, N, dirs=128, texel=0.02, bias=0.035)
    # The surfaces are drawn from both sides (the cabin's lining is the skin's back face): take the better side, so a
    # vertex is not darkened for facing into the cabin.
    ao2 = occlusion(samples, V, -N, dirs=64, texel=0.02, bias=0.035)
    ao = np.maximum(ao, np.where(np.array(d["mats"]) == 3, ao2, 0))
    data = np.clip(np.round(ao * 255), 0, 255).astype(np.uint8).tobytes()
    sha = hashlib.sha256(data).hexdigest()
    name = f"c172-ao-{sha[:12]}.bin"
    for old in os.listdir(out_dir):
        if old.startswith("c172-ao-") and old != name: os.remove(os.path.join(out_dir, old))
    open(os.path.join(out_dir, name), "wb").write(data)
    path = os.path.join(out_dir, "aircraft.json")
    manifest = json.load(open(path)) if os.path.exists(path) else {"format": 1}
    manifest["c172_ao"] = {"file": name, "sha256": sha, "bytes": len(data), "vertices": len(V), "positions_sha256": d["sha"],
                           "built": "occlusion of layers/aircraft.js c172Mesh (built in code), 128 directions, 2 cm texels", "mean": round(float(ao.mean()), 3)}
    json.dump(manifest, open(path, "w"), indent=1)
    print(f"{name}: {len(V)} vertices, mean occlusion {ao.mean():.3f}")


# ---- glTF 2.0 binary (authored assets) ----------------------------------------------------------------------------

def read_glb(path):
    """Positions, normals and indices of every triangle primitive in a .glb, with node transforms applied. Own parser:
    a JSON chunk and a BIN chunk (Khronos glTF 2.0, section 4.4); no code from the file is run."""
    data = open(path, "rb").read()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2: raise ValueError("not glTF 2.0 binary")
    off, js, binc = 12, None, b""
    while off < length:
        clen, ctype = struct.unpack_from("<II", data, off)
        chunk = data[off + 8: off + 8 + clen]
        if ctype == 0x4E4F534A: js = json.loads(chunk)
        elif ctype == 0x004E4942: binc = chunk
        off += 8 + clen
    # NASA's current .glb files (X-57, Global Hawk) require Draco mesh compression: decoding it needs a Draco
    # decoder, which this bake does not have (no new dependencies); say so rather than read garbage.
    if "KHR_draco_mesh_compression" in (js.get("extensionsRequired") or []):
        raise ValueError("Draco-compressed glTF (KHR_draco_mesh_compression is required): decompress it first (e.g. with gltf-transform) or add a Draco decoder")
    COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
    NUM = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
    def acc(i):
        a = js["accessors"][i]; bv = js["bufferViews"][a["bufferView"]]
        dt = np.dtype(COMP[a["componentType"]]); n = NUM[a["type"]]
        start = bv.get("byteOffset", 0) + a.get("byteOffset", 0); stride = bv.get("byteStride", 0) or dt.itemsize * n
        raw = np.frombuffer(binc, np.uint8, count=stride * (a["count"] - 1) + dt.itemsize * n, offset=start)
        out = np.lib.stride_tricks.as_strided(raw, shape=(a["count"], dt.itemsize * n), strides=(stride, 1)).copy()
        return out.view(dt).reshape(a["count"], n)
    def local(node):
        if "matrix" in node: return np.array(node["matrix"], float).reshape(4, 4).T
        T = np.eye(4); T[:3, 3] = node.get("translation", [0, 0, 0])
        x, y, z, w = node.get("rotation", [0, 0, 0, 1])
        R = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)], [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)], [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])
        S = np.diag(node.get("scale", [1, 1, 1]) + [1]); Rm = np.eye(4); Rm[:3, :3] = R
        return T @ Rm @ S
    V, F, prims = [], [], 0
    def walk(ni, parent):
        node = js["nodes"][ni]; Mx = parent @ local(node)
        nonlocal prims
        if "mesh" in node:
            for pr in js["meshes"][node["mesh"]]["primitives"]:
                if pr.get("mode", 4) != 4: continue
                pos = acc(pr["attributes"]["POSITION"]).astype(float)
                idx = acc(pr["indices"]).reshape(-1, 3) if "indices" in pr else np.arange(len(pos)).reshape(-1, 3)
                h = np.c_[pos, np.ones(len(pos))] @ Mx.T
                base = sum(len(v) for v in V); V.append(h[:, :3]); F.append(idx + base); prims += 1
        for c in node.get("children", []): walk(c, Mx)
    scene = js.get("scenes", [{"nodes": list(range(len(js["nodes"])))}])[js.get("scene", 0)]
    for ni in scene["nodes"]: walk(ni, np.eye(4))
    V = np.concatenate(V); F = np.concatenate(F)
    return {"vertices": V, "faces": F, "primitives": prims, "materials": len(js.get("materials", [])), "textures": len(js.get("images", [])),
            "generator": js.get("asset", {}).get("generator"), "copyright": js.get("asset", {}).get("copyright")}


def write_glb(path, V, F):
    """A minimal glTF 2.0 binary (one mesh, positions and u32 indices): the importer's round-trip test."""
    pos = np.asarray(V, "<f4").tobytes(); idx = np.asarray(F, "<u4").tobytes()
    js = {"asset": {"version": "2.0", "generator": "bake/aircraft.py write_glb"}, "scenes": [{"nodes": [0]}], "scene": 0,
          "nodes": [{"mesh": 0, "translation": [1.0, 2.0, 3.0]}], "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
          "buffers": [{"byteLength": len(pos) + len(idx)}],
          "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pos)}, {"buffer": 0, "byteOffset": len(pos), "byteLength": len(idx)}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(V), "type": "VEC3"}, {"bufferView": 1, "componentType": 5125, "count": int(np.size(F)), "type": "SCALAR"}]}
    j = json.dumps(js).encode(); j += b" " * ((-len(j)) % 4)
    b = pos + idx
    out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(j) + 8 + len(b)) + struct.pack("<II", len(j), 0x4E4F534A) + j + struct.pack("<II", len(b), 0x004E4942) + b
    open(path, "wb").write(out)


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "--selftest":
        import tempfile
        _, V, mat, part, F = sr71(); V, mat, part, F = weld(V, mat, part, F)
        path = os.path.join(tempfile.mkdtemp(), "t.glb"); write_glb(path, V, F)
        g = read_glb(path)
        assert np.allclose(g["vertices"], V + [1.0, 2.0, 3.0], atol=1e-4) and (g["faces"] == F).all()
        Vs, Fs, _, _ = simplify(V, F, mat, part, 4000)
        print(f"self-test: glb round trip of {len(V)} vertices exact; quadric simplification {len(F)} -> {len(Fs)} triangles")
    elif len(sys.argv) == 3 and sys.argv[1] == "--import":
        g = read_glb(sys.argv[2])
        V = g["vertices"]; ext = V.max(0) - V.min(0)
        print(f"{sys.argv[2]}: {len(V)} vertices, {len(g['faces'])} triangles in {g['primitives']} primitives, {g['materials']} materials, "
              f"{g['textures']} images; extent {ext.round(3).tolist()} (file units); generator {g['generator']!r}; copyright {g['copyright']!r}")
        Vw, mw, pw, Fw = weld(V.tolist(), [0] * len(V), [0] * len(V), g["faces"].tolist(), eps=1e-6 * float(ext.max()))
        t = max(500, len(Fw) // 4)
        Vs, Fs, _, _ = simplify(Vw, Fw, mw, pw, t)
        print(f"welded {len(Vw)} vertices; simplified by quadric error to {len(Fs)} triangles (asked {t})")
    else:
        out = sys.argv[1] if len(sys.argv) > 1 else "web/aircraft"
        build(out); c172_occlusion(out)
