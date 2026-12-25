"""What a New York building wears: facade pattern, storey and window sizes, colours, roof, and how it is lit (bake/city.py asks for every building).

Known towers come from bake/nyc_towers.json (each entry names its source). For all others nothing public says what the walls are made of, so the rest is INFERRED:
the shares of materials by height, footprint and district are CHOSEN from what the reference photographs show (docs/city-picture.md), moved by the one
thing the lidar does measure, how the walls answer at 1064 nm: many bright returns are masonry, few are glass. A seed from the place keeps every bake the same."""
import math

RES, OFFICE, HOTEL, PLANT, RETAIL, PARKING = range(6)
BLANK, PUNCHED, PAIRS, PIERS, RIBBON, CURTAIN, SPANDREL, GRID, BALCONY, WALKUP, LOUVRE = range(11)
# sRGB, from photographs in daylight. (weight, colour)
BRICK_RED = [(4, (124, 84, 70)), (3, (138, 100, 84)), (3, (106, 74, 64)), (2, (150, 116, 98))]
BRICK_TAN = [(4, (176, 154, 126)), (3, (190, 172, 146)), (2, (160, 138, 112)), (2, (201, 187, 164))]
BRICK_BROWN = [(3, (124, 104, 88)), (2, (106, 90, 78)), (2, (140, 118, 98))]
BRICK_WHITE = [(3, (200, 196, 186)), (2, (186, 182, 172))]
STONE = [(4, (188, 178, 158)), (3, (172, 164, 148)), (2, (204, 196, 180)), (1, (150, 144, 134))]
CONCRETE = [(3, (164, 160, 152)), (2, (146, 144, 138)), (1, (182, 178, 170))]
PAINTED = [(3, (214, 210, 200)), (1, (150, 150, 148)), (1, (96, 92, 88)), (1, (170, 150, 120))]
METAL = [(2, (92, 96, 100)), (2, (58, 60, 64)), (1, (128, 132, 134)), (1, (78, 66, 56))]
GLASS = [(4, (108, 126, 136)), (3, (88, 106, 118)), (2, (128, 144, 146)), (2, (68, 80, 88)), (1, (98, 126, 122))]
WINDOW = [(1, (58, 66, 74))]
ROOFS = [(5, (168, 166, 160)), (4, (128, 126, 122)), (3, (96, 94, 92)), (2, (200, 198, 192)), (1, (120, 92, 80))]

def _h(*k):
    x = 2166136261
    for v in k:
        for b in int(v & 0xffffffff).to_bytes(4, "little"): x = ((x ^ b) * 16777619) & 0xffffffff
    x ^= x >> 15; x = (x * 2246822519) & 0xffffffff; x ^= x >> 13
    return x / 4294967296
def pick(mix, u):
    t = sum(w for w, *_ in mix) * u
    for w, *v in mix:
        t -= w
        if t <= 0: return v[0]
    return mix[-1][1]
def vary(c, u, v):
    k = 1 + (u - .5) * .36; w = (v - .5) * 12
    return tuple(int(max(0, min(255, round(x)))) for x in (c[0] * k + w, c[1] * k, c[2] * k - w))

def district(lat, lon):
    """(old, tall): old brick quarters, and the two office centres."""
    if lat < 40.7135 and -74.0185 < lon < -74.0000 and lat > 40.7005: return "downtown"
    if 40.7480 < lat < 40.7660 and -73.9930 < lon < -73.9660: return "midtown"
    if 40.7135 <= lat < 40.7420 and -74.0140 < lon < -73.9720: return "village"
    if -74.02 < lon < -73.93 and lat > 40.742: return "uptown"
    if lon < -74.02 or (lon < -74.005 and lat > 40.76): return "jersey"
    return "borough"

def assign(b):
    """The building record (dict, the fields of SIMSKY2) for a building `b`: lat, lon, height, area, new, wall_refl, wall_dens, roof_refl, table."""
    lat, lon, H, A = b["lat"], b["lon"], b["height"], b["area"]; key = (round(lat * 1e5), round(lon * 1e5) & 0xffffffff); u = [_h(*key, k) for k in range(12)]
    D = district(lat, lon); refl, dens = b.get("wall_refl"), b.get("wall_dens")
    masonry = None if dens is None or refl is None else (dens > .5)
    new = bool(b.get("new")); lit = 0; crown, cl = (120, 160, 140), (255, 236, 200)
    def out(pattern, floor, bay, win, winh, use, wall, glass, gloss=0, roof=None):
        r = roof or vary(pick(ROOFS, u[7]), u[8], .5)
        if roof is None and b.get("roof_refl") is not None: k = .55 + .9 * min(1, b["roof_refl"] / 45000); r = tuple(int(min(225, x * k)) for x in r)
        return dict(pattern=pattern, floor=floor, bay=bay, win=win, winh=winh, use=use, wall=wall, glass=glass, roof=r, gloss=gloss, crown=crown, crown_light=lit, crown_colour=cl, seed=int(u[11] * 255))
    t = b.get("table")
    if t:
        crown = tuple(t.get("crown") or crown); L = t.get("crown_light")
        if L: lit, cl = int(L.get("level", 120)), tuple(L.get("colour", cl))
        o = out(t["pattern"], t["floor_m"], t["bay_m"], t["win"], t["winh"], t["use"], tuple(t["wall"]), tuple(t["glass"]), t.get("gloss", 0), tuple(t["roof"]) if t.get("roof") else None)
        if t.get("seed") is not None: o["seed"] = int(t["seed"])          # how much of it is lit by night and in what white (city-wgsl.js roomLight) hangs on this
        return o
    glassy = masonry is False or (masonry is None and new and H > 40)
    if H < 9 and A > 1500: return out(BLANK if u[0] < .5 else PUNCHED, 5, 5, .3, .25, PLANT if u[1] < .5 else RETAIL, vary(pick(PAINTED + CONCRETE, u[2]), u[3], u[4]), pick(WINDOW, 0))
    if H < 26:     # rows of old walk-ups, lofts and houses
        mix = {"village": [(5, BRICK_RED), (2, BRICK_BROWN), (2, BRICK_TAN), (4, PAINTED), (2, STONE)], "downtown": [(4, BRICK_RED), (3, STONE), (2, BRICK_TAN), (4, PAINTED)],
               "borough": [(5, BRICK_RED), (3, BRICK_BROWN), (3, BRICK_TAN), (5, PAINTED)], "jersey": [(4, BRICK_RED), (3, PAINTED), (3, BRICK_TAN)]}.get(D, [(4, BRICK_RED), (3, BRICK_TAN), (3, STONE), (4, PAINTED)])
        p = WALKUP if A < 700 and H > 11 and u[0] < .6 else PUNCHED if u[0] < .85 else PAIRS
        return out(p, 3.3 + .5 * u[1], 1.7 + .7 * u[5], .56 + .14 * u[6], .58 + .1 * u[9], RES if A < 900 else (OFFICE if u[10] < .5 else RETAIL), vary(pick(pick(mix, u[2]), u[3]), u[4], u[9]), pick(WINDOW, 0))
    office = D in ("downtown", "midtown") and (A > 900 or u[10] < .5) or A > 2600 and u[10] < .5
    if glassy and (H > 45 or u[0] < .5):
        if office: return out(CURTAIN if u[0] < .6 else SPANDREL if u[0] < .85 else RIBBON, 3.9, 1.5, .93, .74 if u[0] < .6 else .55, OFFICE, vary(pick(METAL, u[2]), u[3], .5), vary(pick(GLASS, u[4]), u[5], .5), 160)
        return out(BALCONY if u[0] < .3 else SPANDREL if u[0] < .75 else CURTAIN, 3.1, 1.8, .85, .7, RES if u[9] < .8 else HOTEL, vary(pick(METAL + CONCRETE, u[2]), u[3], .5), vary(pick(GLASS, u[4]), u[5], .5), 120)
    if office:     # set-back masonry before the war, slabs after it
        if H > 60 and u[0] < .28: return out(RIBBON if u[1] < .5 else GRID, 3.8, 1.8, .9, .5, OFFICE, vary(pick(CONCRETE + METAL, u[2]), u[3], u[4]), pick(GLASS, u[5]), 40)
        return out(PIERS if u[0] < .6 else PUNCHED, 3.7, 1.9 + .6 * u[1], .62, .62, OFFICE, vary(pick(pick([(5, STONE), (4, BRICK_TAN), (2, BRICK_BROWN), (1, BRICK_WHITE)], u[2]), u[3]), u[4], u[9]), pick(WINDOW, 0))
    slab = H > 38 and A > 550
    mix = [(5, BRICK_RED), (3, BRICK_BROWN), (3, BRICK_TAN), (1, BRICK_WHITE), (1, CONCRETE)] if D in ("village", "borough") else [(4, BRICK_TAN), (3, BRICK_RED), (3, BRICK_BROWN), (2, BRICK_WHITE), (2, STONE), (1, CONCRETE)]
    return out(BALCONY if slab and u[0] < .25 else PAIRS if u[0] < .5 else PUNCHED, 2.95 + .25 * u[1], 2.4 + 1. * u[5], .6 + .1 * u[6], .55, RES if u[10] < .88 else HOTEL, vary(pick(pick(mix, u[2]), u[3]), u[4], u[9]), pick(WINDOW, 0))

def pack(r):
    """24 bytes of SIMSKY2."""
    b = lambda x: int(max(0, min(255, round(x))))
    return bytes([r["pattern"], b(r["floor"] / .05), b(r["bay"] / .05), b(r["win"] * 255), b(r["winh"] * 255), r["use"], *map(b, r["wall"]), *map(b, r["glass"]), *map(b, r["roof"]), b(r["gloss"]), *map(b, r["crown"]), b(r["crown_light"]), *map(b, r["crown_colour"]), r["seed"]])
