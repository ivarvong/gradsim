"""The Statue of Liberty, her pedestal and Fort Wood, written into nyc_towers.json as lofts and blocks.

From the 2017 lidar at half a metre: the fort's star, the terraces and the pedestal (sides, turn, heights NAVD88), where the figure faces (147 degrees true), the torch's place and
its balcony's height, the crown's and the tablet's reach. From the published heights (Wikipedia): 46.05 m heel to torch, 33.86 m heel to the top of the head, the tablet 7.19 by 4.14 m.
The figure's side view (F, along the way she faces) was read off the reference photograph air-liberty-dusk-2018 (6.7 pixels a metre; +/- 0.4 m); her width across (R) off the lidar.
Folds, rays and the arm's joints are CHOSEN between those.   Run: python3 bake/liberty.py, then bake/city.py encode."""
import json, math, os
import numpy as np
PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "nyc_towers.json")
FACES = math.radians(147); FWD, RIGHT = np.array([math.sin(FACES), math.cos(FACES)]), np.array([math.sin(FACES + math.pi / 2), math.cos(FACES + math.pi / 2)]); MID = np.array([-.6, 1.6])
at = lambda q, c=(0, 0): [[round(float(v), 2) for v in np.asarray(c) + f * FWD + r * RIGHT] for f, r in q]          # (forward, right) to (east, north)
square = lambda s: at([(-s, -s), (s, -s), (s, s), (-s, s)], MID)
STAR = [[-9.1, -47.4], [-20.1, -31.4], [-34.1, -32.9], [-31.1, -18.4], [-46.1, -14.9], [-39.1, -1.9], [-47.6, 10.6], [-33.6, 19.6], [-35.6, 34.1], [-20.1, 35.1], [-18.1, 46.6], [-4.6, 39.1],
        [8.9, 47.6], [16.4, 34.6], [30.4, 36.6], [28.4, 20.6], [43.4, 18.6], [36.9, 5.6], [47.9, -10.9], [32.9, -17.9], [28.4, -41.9], [2.9, -36.4]]

def body(ring, a, b, **k): return dict(kind="body", ring=ring, base=a, top=b, no_windows=True, **k)
def loft(r0, r1, a, b, **k): return dict(kind="loft", ring=r0, ring_top=r1, base=round(a, 2), top=round(b, 2), no_windows=True, **k)

def stone():
    P = [body(STAR, 3.6, 12.1), body(square(20.1), 12., 16.1), body(square(13.), 16., 19.), loft(square(10.4), square(9.7), 19., 24.2), loft(square(8.7), square(7.9), 24.2, 39.4),
         loft(square(8.2), square(9.), 38.6, 39.6), body(square(9.), 39.6, 41.5), body(square(7.6), 41.5, 46.6)]
    for f, r in ((1, 0), (0, 1), (-1, 0), (0, -1)):          # on each side the loggia: a lit wall behind four square columns
        box = lambda s0, s1, d0, d1: at([(f * d + r * s, r * d - f * s) for d, s in ((d0, s0), (d0, s1), (d1, s1), (d1, s0))], MID)
        P.append(dict(kind="loft", ring=box(-3.6, 3.6, 7.6, 8.32), ring_top=box(-3.6, 3.6, 7.6, 8.12), base=33.6, top=38.2, lit=True))
        for s in (-3.6, -1.2, 1.2, 3.6): P.append(body(box(s - .42, s + .42, 7.6, 8.8), 33.2, 38.6))
    return P

def figure():
    n = 28; T = [2 * math.pi * k / n for k in range(n)]
    def oval(f0, f1, half, r=0., fold=0., turn=0.):          # f0 to f1 along F, `half` to each side of r along R; folds: every other point in or out
        return at([((f0 + f1) / 2 + (f1 - f0) / 2 * math.copysign(abs(math.cos(t)) ** .85, math.cos(t)) * (1 + (fold if k % 2 else -fold) * (1 + .6 * math.sin(3 * t + turn))),
                    r + half * math.copysign(abs(math.sin(t)) ** .85, math.sin(t)) * (1 + (fold if k % 2 else -fold))) for k, t in enumerate(T)])
    ball = lambda f, r, s, k=10: at([(f + s * math.cos(2 * math.pi * i / k), r + s * math.sin(2 * math.pi * i / k)) for i in range(k)])
    P = [body(square(2.), 3.6, 46.8), body(square(6.4), 46.6, 47.6)]          # (the iron pylon that ties her down through the pedestal, unseen: with it her record stands on the ground)
    # the robe, foot to neck: height, back, front, half width, middle, folds
    B = [(47.6, -6.3, 4.4, 4.9, -.2, .05), (51.5, -5.6, 4.4, 4.3, -.1, .07), (56., -4.9, 4.8, 4.0, .1, .075), (61., -4.6, 5.3, 4.2, .1, .075), (66., -4.8, 5.4, 4.6, .1, .07), (70., -4.9, 5.1, 4.8, .2, .06),
         (73., -4.2, 4.2, 4.6, .3, .045), (75., -2.9, 3.2, 3.5, .4, .03), (76.3, -1.7, 1.9, 1.6, .4, 0.), (77.3, -1.6, 1.8, 1.5, .4, 0.)]
    for a, b in zip(B, B[1:]): P.append(loft(oval(*a[1:]), oval(*b[1:]), a[0], b[0]))
    H = [(77., -1.7, 2.0, 1.55), (78.2, -2.2, 2.45, 1.95), (79.6, -2.4, 2.4, 2.0), (80.5, -1.4, 1.5, 1.2)]
    for a, b in zip(H, H[1:]): P.append(loft(oval(a[1], a[2], a[3], .4), oval(b[1], b[2], b[3], .4), a[0], b[0]))
    P.append(loft(oval(-1.6, 2.75, 2.3, .4), oval(-1.5, 3.1, 2.65, .4), 79.2, 80.3))          # the diadem
    for k in range(-3, 4):          # seven rays, a fan from ear to ear leaning forward
        t = math.radians(25 * k); f = lambda d: (.9 + .35 * d * math.cos(t), .4 + d * math.sin(t))
        z = lambda d: 79.4 + .94 * d * math.cos(t)
        P.append(loft(ball(*f(1.9), .28, 6), ball(*f(4.9), .07, 6), z(1.9), z(4.9)))
    def limb(q):
        for a, b in zip(q, q[1:]): P.append(loft(ball(*a[1:]), ball(*b[1:]), a[0], b[0]))
    limb([(69.5, .3, 3.4, 1.9), (73.5, 1.0, 3.9, 2.0), (76.5, 2.2, 4.1, 1.6), (79.5, 3.4, 4.2, 1.15), (83., 4.5, 4.3, .85), (85.6, 5.0, 4.3, .75), (86.6, 5.1, 4.3, .9)])          # the right arm in its sleeve, and the hand
    limb([(84.6, 5.1, 4.3, .4), (87.3, 5.1, 4.3, .8), (88.3, 5.1, 4.3, 1.75), (89.1, 5.1, 4.3, 1.75)])                         # the torch and its balcony
    limb([(89.1, 5.1, 4.3, .8), (90.2, 5.1, 4.3, 1.15), (91.4, 5.0, 4.3, .75), (92.6, 5.2, 4.3, .12)])                           # its flame
    limb([(61.5, 1.2, -5.0, 1.5), (65., .3, -5.4, 1.7), (69., -.2, -4.6, 1.7), (73., 0., -3.6, 1.6)])                            # the left arm, bent about the tablet
    slab = lambda f, r: at([(f - 1.9, r + .45), (f - 2.1, r - .45), (f + 1.9, r - .45), (f + 2.1, r + .45)])
    P.append(loft(slab(1.0, -5.9), slab(-1.4, -7.6), 61.2, 68.0))                                                              # the tablet
    return P

if __name__ == "__main__":
    L = json.load(open(PATH)); i = next(k for k, t in enumerate(L) if t["name"] == "Statue of Liberty"); L = [t for t in L if t["name"] != "Fort Wood and the pedestal"]; t = L[i]
    src = "https://en.wikipedia.org/wiki/Statue_of_Liberty; places, turn and heights off the 2017 lidar, the figure's side view off a photograph (bake/liberty.py)"
    t.update(datum="navd88", source=src, parts=figure(), crown=[140, 166, 150], crown_light=dict(level=150, colour=[255, 240, 176]))
    p = dict(t); p.update(crown=[168, 152, 126], wall=[168, 152, 126], name="Fort Wood and the pedestal", height_m=46.6, roof_m=46.6, tip_m=46.6, parts=stone(), crown_light=dict(level=26, colour=[255, 200, 128]))
    L.insert(i + 1, p); open(PATH, "w").write("[\n" + ",\n".join(json.dumps(e, ensure_ascii=False) for e in L) + "\n]\n"); print(len(t["parts"]), len(p["parts"]))
