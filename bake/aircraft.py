"""Aircraft assets: a mesh per aircraft in a compact, content-fingerprinted runtime format, with levels of detail,
per-vertex ambient occlusion and separately moving parts, plus a manifest that records sources, terms and the
dimensions checked.

Sources. The intent is authored, public-domain models (U.S. Government works). NASA 3D Resources
(github.com/nasa/NASA-3D-Resources at 11ebb4ee, and the 375 entries of science.nasa.gov/3d-resources/, both checked on
28 November 2026) has no SR-71 and no Cessna 172: its aircraft are the X-57 Maxwell (.glb, .vsp3), Global Hawk (.glb)
and SOFIA. So the SR-71 here is BUILT IN CODE (`sr71()` below) from:
  - Dimensions: SR-71A-1 Flight Manual (USAF, 31 Oct 1989, declassified; archive.org item
    0003756-lockheed-sr-71-03, "Public Domain Mark 1.0"), section I, "Dimensions": length (overall) 107.4 ft,
    height (to top of rudders) 18.5 ft, wing span 55.6 ft, wing area (reference) 1605 sq ft, tread (MLG middle wheel
    centerlines) 16.67 ft.
  - Proportions read off NASA photographs (public domain, NASA Image and Video Library): EC91-0365-7 (head-on, on the
    ramp at Palmdale: nacelle, gear and fin positions, measured with the tread as the scale at the gear's depth and a
    perspective correction by distance), EC97-44295-84 (from above), EC97-44295-29 and -100 (side and rear three-quarter),
    and the flight manual's Figure 1-1 (general arrangement). Every station below not given by the manual is
    APPROXIMATE (within about 0.3 m of what the photographs show, by eye) and marked so in the manifest.
The importer (`read_glb`) is for authored assets when one exists: it reads glTF 2.0 binary (positions, normals,
indices, node transforms) with this file's own code; `--import x.glb` reports what a file holds. It was exercised on
NASA's X-57 and Global Hawk models (not shipped).

Method (each step CHOSEN where not cited):
  1. Geometry: lofted sections (fuselage with chines, nacelles, spikes, wings with elevons cut on hinge lines at a
     constant 1.0 m chord (APPROXIMATE), all-moving fins canted 15 degrees inward, gear and doors, drag chute), welded.
  2. Levels of detail by edge collapse with quadric error metrics (Garland and Heckbert 1997, "Surface Simplification
     Using Quadric Error Metrics"), never across a part or material boundary and never moving an open boundary.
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
MATERIALS = ["paint", "titanium", "glass", "tyre", "gear", "nozzle", "chute", "well", "metal"]
PARTS = ["body", "elevonLO", "elevonLI", "elevonRI", "elevonRO", "finL", "finR", "spikeL", "spikeR",
         "noseGear", "mainGearL", "mainGearR", "noseDoors", "mainDoorL", "mainDoorR", "chute"]
M = {k: i for i, k in enumerate(MATERIALS)}
P = {k: i for i, k in enumerate(PARTS)}


class Mesh:
    """Triangles with a material and a part per vertex (positions in the station frame while building)."""
    def __init__(self):
        self.v, self.mat, self.part, self.f = [], [], [], []

    def add(self, pts, faces, mat, part):
        base = len(self.v)
        self.v.extend(pts); self.mat.extend([mat] * len(pts)); self.part.extend([part] * len(pts))
        self.f.extend([(a + base, b + base, c + base) for a, b, c in faces])

    def loft(self, rows, mat, part, closed=True, cap0=False, cap1=False):
        """Rows of equal length (each a ring when closed); quads between consecutive rows; optional fans at the ends."""
        R, C = len(rows), len(rows[0])
        pts = [p for r in rows for p in r]
        faces = []
        for i in range(R - 1):
            for j in range(C if closed else C - 1):
                a, b = i * C + j, i * C + (j + 1) % C
                faces += [(a, a + C, b), (b, a + C, b + C)]
        for cap, i in ((cap0, 0), (cap1, R - 1)):
            if cap:
                centre = np.mean(rows[i], axis=0).tolist()
                k = len(pts); pts.append(centre)
                for j in range(C):
                    a, b = i * C + j, i * C + (j + 1) % C
                    faces.append((k, a, b) if i == 0 else (k, b, a))
        # Face outwards: flip the whole loft if its faces point towards its centroid on balance.
        P_ = np.asarray(pts, float); Fa = np.asarray(faces)
        n = np.cross(P_[Fa[:, 1]] - P_[Fa[:, 0]], P_[Fa[:, 2]] - P_[Fa[:, 0]])
        if np.einsum("ij,ij->", n, P_[Fa].mean(1) - P_.mean(0)) < 0: faces = [(a, c, b) for a, b, c in faces]
        self.add(pts, faces, mat, part)


# ---- The SR-71 (station frame: X aft of the pitot tip, Y right, Z up from the ground, gear down, level) -------------

L_TOTAL = PUBLISHED["length_m"]; HALF_SPAN = PUBLISHED["span_m"] / 2
PITOT = 1.5                                # pitot boom ahead of the nose (APPROXIMATE)
EYE = (6.55, 0.0, 2.80)                    # pilot's eye (APPROXIMATE, from EC97-44295-29 and Figure 1-1)
CG = (20.0, 0.0, 1.90)                    # centre of gravity, about 25 % of the reference chord (APPROXIMATE)
NACELLE_Y, NACELLE_Z = 4.24, 2.05          # nacelle centre line (EC91-0365-7, perspective-corrected)
SPIKE_TIP, LIP, NOZZLE = 13.4, 15.6, 29.9  # inlet spike tip, cowl lip, ejector exit (APPROXIMATE)
FIN_CANT = math.radians(15)                # fins canted inward (APPROXIMATE, EC91-0365-7 shows 15-20)
MAIN_X, NOSE_X = 21.0, 9.5                 # gear stations (wheelbase 11.5 m, APPROXIMATE)
MAIN_R, NOSE_R = 0.42, 0.33                # tyre radii (APPROXIMATE)


def interp(table, x, col):
    xs = [r[0] for r in table]
    return float(np.interp(x, xs, [r[col] for r in table]))


# Fuselage stations: X, core half width, top above chine, depth below chine, chine half span, top exponent.
FUSE = [
    (PITOT, 0.00, 0.00, 0.00, 0.00, 2.0), (2.3, 0.15, 0.17, 0.14, 0.26, 2.0), (3.4, 0.34, 0.40, 0.30, 0.58, 2.0),
    (4.6, 0.50, 0.68, 0.44, 0.90, 1.8), (5.15, 0.56, 1.00, 0.50, 1.02, 1.05), (5.75, 0.60, 1.20, 0.55, 1.14, 1.35),
    (6.8, 0.64, 1.24, 0.58, 1.30, 1.9), (7.7, 0.66, 1.20, 0.60, 1.42, 1.6), (8.6, 0.68, 1.10, 0.62, 1.52, 1.9),
    (10.5, 0.72, 1.00, 0.66, 1.72, 2.2), (12.5, 0.75, 0.94, 0.68, 2.02, 2.2), (14.5, 0.76, 0.90, 0.68, 2.55, 2.2),
    (16.6, 0.77, 0.86, 0.66, 3.20, 2.2), (17.5, 0.77, 0.84, 0.64, 3.35, 2.2), (28.9, 0.74, 0.70, 0.58, 3.35, 2.2),
    (29.6, 0.70, 0.64, 0.54, 0.80, 2.2), (31.2, 0.46, 0.42, 0.36, 0.50, 2.2), (L_TOTAL, 0.12, 0.10, 0.10, 0.14, 2.0),
]
INNER_TE, ELEVON_CHORD = 29.1, 1.0


def chine_z(x):
    """Height of the chine above the ground: the nose is cambered down (APPROXIMATE)."""
    return 1.98 - 0.38 * max(0.0, (8.0 - x) / 6.5) ** 1.5


def section_curve(x, ys):
    """Upper and lower surface heights at lateral positions ys for fuselage station x (chine edge sharp)."""
    rb, ht, hb, c, p = (interp(FUSE, x, k) for k in (1, 2, 3, 4, 5))
    zc = chine_z(x)
    a = np.abs(ys)
    t = np.clip(a / max(rb, 1e-4), 0, 1)
    body_u = ht * np.clip(1 - t ** p, 0, 1) ** (1 / p)
    body_l = hb * np.clip(1 - t ** 2.2, 0, 1) ** (1 / 2.2)
    # The chine and inboard wing: a thin wedge to the edge, about 4 % thick at the body, smoothly merged (softmax, 8 cm).
    w = np.clip((c - a) / max(c - rb, 1e-3), 0, 1)
    skirt_u = (0.04 * c + 0.06) * w ** 1.3
    skirt_l = (0.03 * c + 0.05) * w ** 1.3
    k = 0.08
    up = k * np.log(np.exp(body_u / k) + np.exp(skirt_u / k) - 1.0 + 1e-12)
    lo = k * np.log(np.exp(body_l / k) + np.exp(skirt_l / k) - 1.0 + 1e-12)
    up = np.where(a >= c, 0.0, up); lo = np.where(a >= c, 0.0, lo)
    return zc + up, zc - lo, c


def fuselage(m):
    xs = list(np.unique(np.concatenate([np.linspace(PITOT, 5.0, 16), np.linspace(5.0, 9.0, 18), np.linspace(9.0, 28.9, 42),
                                         [INNER_TE - ELEVON_CHORD, INNER_TE, 29.25, 29.6], np.linspace(29.6, L_TOTAL, 8)])))
    N = 22
    s = np.linspace(-1, 1, 2 * N + 1)
    u = np.sign(s) * np.abs(s) ** 0.75                   # denser near the chine edges
    hinge = INNER_TE - ELEVON_CHORD
    # The fuselage forward of the inboard elevons' hinge line, then the aft part in three pieces: body centre and the two
    # inboard elevons (cut along the line where the elevon meets the body, so it can move).
    def rows_for(xlist, lo_frac=-1.0, hi_frac=1.0, ybreak=None):
        rows = []
        for x in xlist:
            _, _, c = section_curve(x, np.zeros(1))
            c = max(c, 1e-3)
            if ybreak is None: ys = u * c
            else:
                a, b = ybreak
                ys = np.linspace(a, b, 2 * N + 1) if True else None
            zu, zl, _ = section_curve(x, ys)
            ring = [(x, float(y), float(z)) for y, z in zip(ys[::-1], zu[::-1])] + [(x, float(y), float(z)) for y, z in zip(ys[1:-1], zl[1:-1])]
            rows.append(ring)
        return rows
    fwd = [x for x in xs if x <= hinge + 1e-9]
    rows = rows_for(fwd)
    rows[0] = [(PITOT, 0.0, chine_z(PITOT))] * len(rows[0])
    m.loft(rows, M["paint"], P["body"])
    aft = [x for x in xs if hinge - 1e-9 <= x <= INNER_TE + 1e-9]
    rb_e = 0.86                                           # elevon inner edge (APPROXIMATE)
    for part, (a, b) in ((P["body"], (-rb_e, rb_e)), (P["elevonLI"], (-3.35, -rb_e)), (P["elevonRI"], (rb_e, 3.35))):
        rows = []
        for x in aft:
            ys = np.linspace(a, b, 2 * N + 1 if part == P["body"] else 12)
            ys = np.clip(ys, -max(section_curve(x, np.zeros(1))[2], 1e-3), max(section_curve(x, np.zeros(1))[2], 1e-3))
            zu, zl, _ = section_curve(x, ys)
            ring = [(x, float(y), float(z)) for y, z in zip(ys[::-1], zu[::-1])] + [(x, float(y), float(z)) for y, z in zip(ys, zl)]
            rows.append(ring)
        m.loft(rows, M["paint"], part, closed=True)
    rows = rows_for([x for x in xs if x >= INNER_TE - 1e-9])
    m.loft(rows, M["paint"], P["body"], cap1=True)
    # Pitot boom (metal).
    ring = lambda x, r: [(x, r * math.cos(2 * math.pi * k / 8), chine_z(PITOT) + 0.02 + r * math.sin(2 * math.pi * k / 8)) for k in range(8)]
    m.loft([ring(0.0, 0.012), ring(0.8, 0.03), ring(PITOT + 0.3, 0.06)], M["metal"], P["body"], cap0=True)


def nacelle_radius(x):
    """Nacelle outer radius along the station (APPROXIMATE): cowl lip, bulge over the engine, ejector."""
    t = [(LIP, 0.80), (16.5, 0.90), (18.5, 0.99), (24.0, 1.02), (27.5, 0.96), (29.0, 0.90), (NOZZLE, 0.84)]
    return interp(t, x, 1)


def nacelles(m):
    K = 36
    for side in (-1, 1):
        yc = side * NACELLE_Y
        ring = lambda x, r, dz=0.0: [(x, yc + r * math.cos(2 * math.pi * k / K), NACELLE_Z + dz + r * math.sin(2 * math.pi * k / K)) for k in range(K)]
        xs = list(np.linspace(LIP, 28.9, 34))
        m.loft([ring(x, nacelle_radius(x)) for x in xs], M["paint"], P["body"])
        # Ejector (titanium, bare), with the nozzle's inner wall and a dark cavity (the afterburner glows there).
        m.loft([ring(x, nacelle_radius(x)) for x in np.linspace(28.9, NOZZLE, 5)], M["titanium"], P["body"])
        m.loft([ring(NOZZLE, 0.84), ring(NOZZLE - 0.05, 0.78), ring(NOZZLE - 1.4, 0.62)], M["titanium"], P["body"])
        m.loft([ring(NOZZLE - 1.4, 0.62), ring(NOZZLE - 1.6, 0.30)], M["nozzle"], P["body"], cap1=True)
        # The inlet: the cowl's inner lip and duct wall, dark inside.
        m.loft([ring(LIP, 0.80), ring(LIP + 0.08, 0.74), ring(LIP + 1.6, 0.70)], M["paint"], P["body"])
        m.loft([ring(LIP + 1.6, 0.70), ring(LIP + 2.0, 0.40)], M["well"], P["body"], cap1=True)
        # The spike: a cone from its tip to the throat, then back into the duct (moves aft with Mach).
        sp = [(SPIKE_TIP, 0.004), (LIP - 0.4, 0.40), (LIP + 0.6, 0.52), (LIP + 2.2, 0.36)]
        m.loft([ring(x, r) for x, r in sp], M["paint"], P["spikeL" if side < 0 else "spikeR"], cap1=True)
        # Fin: all-moving, root on the nacelle's top, canted inward; NACA 0005-like section (APPROXIMATE).
        root_le, root_c, tip_le, tip_c, span = 25.3, 5.0, 27.9, 2.4, 2.76
        rows = []
        for h in np.linspace(0, 1, 6):
            le = root_le + (tip_le - root_le) * h; c = root_c + (tip_c - root_c) * h
            base = np.array([0.0, yc, NACELLE_Z + 0.92])
            up = np.array([0.0, -side * math.sin(FIN_CANT), math.cos(FIN_CANT)])
            nrm = np.array([0.0, math.cos(FIN_CANT), side * math.sin(FIN_CANT)]) * side
            pts = []
            ts = [0, 0.02, 0.08, 0.2, 0.4, 0.6, 0.8, 0.95, 1.0]
            for tt in ts: pts.append(base + up * span * h + np.array([le + c * tt, 0, 0]) + nrm * thick(tt) * c * 0.05)
            for tt in ts[-2:0:-1]: pts.append(base + up * span * h + np.array([le + c * tt, 0, 0]) - nrm * thick(tt) * c * 0.05)
            rows.append([tuple(p) for p in pts])
        m.loft(rows, M["paint"], P["finL" if side < 0 else "finR"], cap1=True)


def thick(t):
    """NACA 4-digit thickness distribution (half thickness over chord, for 100 % thickness)."""
    return 5 * (0.2969 * math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4)


def outer_wings(m):
    """Outboard wings from the nacelle's side to the tips: leading edge swept 52.6 degrees (APPROXIMATE), thin biconvex
    section (about 3 %), the aft 1.0 m an elevon."""
    y0, y1 = NACELLE_Y + 0.85, HALF_SPAN
    le = lambda y: 22.6 + (y - y0) * math.tan(math.radians(52.6))
    te = lambda y: 30.0 - (y - y0) * 0.30
    for side in (-1, 1):
        for part, a, b in ((P["body"], 0.0, None), (P["elevonLO"] if side < 0 else P["elevonRO"], None, 1.0)):
            rows = []
            for y in np.linspace(y0, y1, 7):
                L, T = le(y), te(y)
                hinge = T - ELEVON_CHORD
                xa = L if a is not None else hinge
                xb = hinge if b is None else T
                n = 9
                xs_ = np.linspace(xa, xb, n)
                zc = NACELLE_Z - 0.05 - (y - y0) * 0.03
                half = lambda x: 0.03 * (T - L) * 2 * ((x - L) / (T - L)) * (1 - (x - L) / (T - L)) + 0.004
                ring = [(float(x), side * y, zc + half(x)) for x in xs_[::-1]] + [(float(x), side * y, zc - half(x)) for x in xs_[1:-1]]
                rows.append(ring)
            m.loft(rows, M["paint"], part, cap1=True)


def gear(m):
    """Nose gear (two wheels) and main gear (three wheels each side, the middle ones 16.67 ft apart), legs and doors."""
    def wheel(cx, cy, r, w, part):
        K = 16
        rows = []
        for dy, rr in ((-w / 2, r * 0.62), (-w / 2 + 0.02, r * 0.94), (-w / 2 + 0.05, r), (w / 2 - 0.05, r), (w / 2 - 0.02, r * 0.94), (w / 2, r * 0.62)):
            rows.append([(cx + rr * math.cos(2 * math.pi * k / K), cy + dy, r + rr * math.sin(2 * math.pi * k / K)) for k in range(K)])
        m.loft(rows, M["tyre"], part, cap0=True, cap1=True)
    def leg(a, b, r, part, mat=M["gear"]):
        a, b = np.array(a), np.array(b)
        d = (b - a) / np.linalg.norm(b - a); p = np.cross(d, [1, 0, 0]); p /= np.linalg.norm(p); q = np.cross(d, p)
        ring = lambda c: [tuple(c + r * (math.cos(2 * math.pi * k / 8) * p + math.sin(2 * math.pi * k / 8) * q)) for k in range(8)]
        m.loft([ring(a), ring(b)], mat, part, cap0=True, cap1=True)
    def door(x0, x1, y0, y1, z, part):
        m.add([(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], [(0, 1, 2), (0, 2, 3), (0, 2, 1), (0, 3, 2)], M["paint"], part)
    # Nose gear: two wheels side by side under the forward fuselage; leg up into the bay.
    for dy in (-0.2, 0.2): wheel(NOSE_X, dy, NOSE_R, 0.2, P["noseGear"])
    leg((NOSE_X, 0, NOSE_R), (NOSE_X - 0.15, 0, chine_z(NOSE_X) - 0.3), 0.07, P["noseGear"])
    leg((NOSE_X, -0.32, NOSE_R), (NOSE_X, 0.32, NOSE_R), 0.035, P["noseGear"])
    zb = chine_z(NOSE_X) - interp(FUSE, NOSE_X, 3)
    for s in (-1, 1): door(NOSE_X - 0.9, NOSE_X + 0.6, s * 0.02, s * 0.30, zb + 0.01, P["noseDoors"])
    # Main gear: three wheels abreast (APPROXIMATE spacing 0.42 m), the middle at the published tread.
    for side, part, dpart in ((-1, P["mainGearL"], P["mainDoorL"]), (1, P["mainGearR"], P["mainDoorR"])):
        yc = side * PUBLISHED["tread_m"] / 2
        for dy in (-0.42, 0.0, 0.42): wheel(MAIN_X, yc + dy, MAIN_R, 0.28, part)
        leg((MAIN_X, yc, MAIN_R), (MAIN_X - 0.2, yc, NACELLE_Z - 0.25), 0.11, part)
        leg((MAIN_X, yc - 0.62, MAIN_R), (MAIN_X, yc + 0.62, MAIN_R), 0.05, part)
        leg((MAIN_X + 0.9, yc, NACELLE_Z - 0.3), (MAIN_X - 0.1, yc, MAIN_R + 0.9), 0.05, part)
        door(MAIN_X - 1.2, MAIN_X + 1.4, yc - side * 0.9, yc + side * 0.75, NACELLE_Z - 0.32, dpart)
        # The bay seen past the open doors (dark).
        door(MAIN_X - 1.1, MAIN_X + 1.3, yc - side * 0.85, yc + side * 0.7, NACELLE_Z - 0.12, P["body"])
        m.mat[-4:] = [M["well"]] * 4


def chute(m):
    """The drag chute deployed (ILLUSTRATIVE size and colour: a ribbon canopy about 9 m across, 22 m behind its
    compartment on the upper aft fuselage, Figure 1-1 item 27). Collapsed to a point when stowed."""
    x0, z0 = 22.0, chine_z(22.0) + 0.70
    xc, zc, R = x0 + 24.0, z0 + 0.6, 4.5
    K = 24
    rows = []
    for t, r, dx in ((0.0, R * 0.98, 0.0), (0.35, R * 0.94, 1.4), (0.65, R * 0.76, 2.8), (0.9, R * 0.40, 3.9), (1.0, 0.05, 4.2)):
        rows.append([(xc + dx, r * math.cos(2 * math.pi * k / K), zc + r * math.sin(2 * math.pi * k / K)) for k in range(K)])
    m.loft(rows, M["chute"], P["chute"], closed=True)
    # Rigging lines from the canopy's skirt to the riser (thin quads).
    for k in range(0, K, 3):
        a = np.array((xc, R * 0.98 * math.cos(2 * math.pi * k / K), zc + R * 0.98 * math.sin(2 * math.pi * k / K)))
        b = np.array((x0 + 6.0, 0.0, z0 + 0.3))
        e = np.array((0, 0.02, 0.02))
        m.add([tuple(a - e), tuple(a + e), tuple(b + e), tuple(b - e)], [(0, 1, 2), (0, 2, 3), (0, 2, 1), (0, 3, 2)], M["chute"], P["chute"])
    m.add([(x0, -0.03, z0), (x0, 0.03, z0), (x0 + 6.0, 0.03, z0 + 0.3), (x0 + 6.0, -0.03, z0 + 0.3)], [(0, 1, 2), (0, 2, 3), (0, 2, 1), (0, 3, 2)], M["chute"], P["chute"])


def sr71():
    m = Mesh()
    fuselage(m); nacelles(m); outer_wings(m); gear(m); chute(m)
    return m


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
    """Edge collapse by quadric error (Garland and Heckbert 1997) to about `target` triangles. Vertices on an open
    boundary or where materials or parts meet are locked (never moved); a collapse that would flip a face is refused."""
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
        if len(fs) != 2: locked[u] = locked[w] = True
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
    """Station frame (X aft, Y right, Z up) to body axes (x forward, y right, z down) about the centre of gravity."""
    return np.stack([CG[0] - V[:, 0], V[:, 1], -(V[:, 2] - CG[2])], 1)


def measure(V, mat, part):
    """Dimensions of the model as built, gear down, chute stowed (the station frame)."""
    keep = part != P["chute"]
    W = V[keep]
    return {"length_m": float(W[:, 0].max() - W[:, 0].min()), "span_m": float(W[:, 1].max() - W[:, 1].min()),
            "height_m": float(W[:, 2].max() - min(0.0, W[:, 2].min())), "tread_m": PUBLISHED["tread_m"]}


def build(out_dir, lods=(30000, 9000, 2500)):
    rng = np.random.default_rng(71)
    m = sr71()
    V, mat, part, F = weld(m.v, m.mat, m.part, m.f)
    dims = measure(V, mat, part)
    samples = sample_surface(V, F[part[F[:, 0]] != P["chute"]], 400000, rng)
    levels, blobs = [], []
    for target in lods:
        Vs, Fs, ms, ps = simplify(V, F, mat, part, target) if len(F) > target else (V, F, mat, part)
        Vn, N, mm, pp, Fn = split_normals(Vs, Fs, ms, ps)
        if not levels: ao = occlusion(samples, Vn, N)
        else: ao = transfer_occlusion(levels[0], Vn, N)
        ao[pp == P["chute"]] = 1.0
        B = to_body(Vn); Nb = np.stack([-N[:, 0], N[:, 1], -N[:, 2]], 1)
        levels.append((B, Nb, ao, mm, pp, Fn))
    lo = np.min([l[0].min(0) for l in levels], 0); hi = np.max([l[0].max(0) for l in levels], 0)
    centre, half = (lo + hi) / 2, (hi - lo) / 2 * 1.0001
    header = {"format": "SIMACM1", "aircraft": "sr71", "axes": "body: x forward, y right, z down, metres from the centre of gravity",
              "centre": centre.round(6).tolist(), "half": half.round(6).tolist(), "materials": MATERIALS, "parts": PARTS,
              "cg_station": list(CG), "eye_body": to_body(np.array([EYE]))[0].round(4).tolist(),
              "gear_contact_body": {"nose": to_body(np.array([[NOSE_X, 0, 0]]))[0].round(4).tolist(),
                                    "main": to_body(np.array([[MAIN_X, PUBLISHED["tread_m"] / 2, 0]]))[0].round(4).tolist()},
              "hinges": hinges(), "nozzles": [to_body(np.array([[NOZZLE, s * NACELLE_Y, NACELLE_Z]]))[0].round(4).tolist() for s in (-1, 1)],
              "nozzle_radius": 0.78, "spike_travel_m": 0.66, "levels": []}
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
                 "built": "in code (bake/aircraft.py sr71()): no public-domain SR-71 model was found (see bake/aircraft.py header)",
                 "sources": [
                     {"what": "dimensions", "source": "SR-71A-1 Flight Manual, section I 'Dimensions' (USAF, 31 Oct 1989, declassified)",
                      "where": "https://archive.org/details/0003756-lockheed-sr-71-03", "terms": "Public Domain Mark 1.0 (archive.org item metadata); a work of the U.S. Government"},
                     {"what": "proportions (APPROXIMATE)", "source": "NASA photographs EC91-0365-7, EC97-44295-84, EC97-44295-29, EC97-44295-100 (NASA Image and Video Library)",
                      "where": "https://images.nasa.gov", "terms": "NASA media usage guidelines: NASA content is generally not subject to copyright in the United States"},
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


def hinges():
    """Hinge lines of the moving parts in body axes: point and unit axis (the runtime turns parts about them)."""
    b = lambda p: to_body(np.array([p]))[0]
    out = {}
    y0 = NACELLE_Y + 0.85
    for side, name in ((-1, "elevonLO"), (1, "elevonRO")):
        a = b((30.0 - ELEVON_CHORD, side * y0, NACELLE_Z - 0.05)); c = b((30.0 - 0.3 * (HALF_SPAN - y0) - ELEVON_CHORD, side * HALF_SPAN, NACELLE_Z - 0.05 - 0.03 * (HALF_SPAN - y0)))
        out[name] = {"point": a.round(4).tolist(), "axis": ((c - a) / np.linalg.norm(c - a)).round(5).tolist()}
    for side, name in ((-1, "elevonLI"), (1, "elevonRI")):
        a = b((INNER_TE - ELEVON_CHORD, 0, chine_z(28.0))); c = b((INNER_TE - ELEVON_CHORD, side, chine_z(28.0)))
        out[name] = {"point": a.round(4).tolist(), "axis": ((c - a) / np.linalg.norm(c - a)).round(5).tolist()}
    for side, name in ((-1, "finL"), (1, "finR")):
        base = np.array([27.0, side * NACELLE_Y, NACELLE_Z + 0.92])
        up = np.array([0.0, -side * math.sin(FIN_CANT), math.cos(FIN_CANT)])
        a = b(base); c = b(base + up)
        out[name] = {"point": a.round(4).tolist(), "axis": ((c - a) / np.linalg.norm(c - a)).round(5).tolist()}
    # Gear: the nose leg swings forward into its bay; the main legs swing inboard (APPROXIMATE).
    out["noseGear"] = {"point": b((NOSE_X - 0.15, 0, chine_z(NOSE_X) - 0.3)).round(4).tolist(), "axis": [0, 1, 0]}
    for side, name in ((-1, "mainGearL"), (1, "mainGearR")):
        out[name] = {"point": b((MAIN_X - 0.2, side * PUBLISHED["tread_m"] / 2, NACELLE_Z - 0.25)).round(4).tolist(), "axis": [1, 0, 0]}
        out["mainDoor" + name[-1]] = {"point": b((MAIN_X, side * (PUBLISHED["tread_m"] / 2 + 0.75), NACELLE_Z - 0.32)).round(4).tolist(), "axis": [1, 0, 0]}
    out["noseDoors"] = {"point": b((NOSE_X, 0, chine_z(NOSE_X) - interp(FUSE, NOSE_X, 3))).round(4).tolist(), "axis": [1, 0, 0]}
    out["chute"] = {"point": b((22.0, 0, chine_z(22.0) + 0.70)).round(4).tolist(), "axis": [0, 1, 0]}
    return out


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
        m = sr71(); V, mat, part, F = weld(m.v, m.mat, m.part, m.f)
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
